using System;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using ControlMe.Agent.Core;

namespace ControlMe.Agent;

/// <summary>
/// The native productivity tabs (الإنتاجية / الأفكار / جدولي / النوم), built
/// in code and wired to the signed-in personal account (AccountClient →
/// Supabase PostgREST with RLS). No WebView: each tab reads and writes the
/// same rows the dashboard uses. The account sign-in here is separate from
/// device control — it never issues device commands.
/// </summary>
public partial class MainWindow
{
    private string? _editingNoteId;          // notes: which note the top form is editing
    private DateTime _planDay = DateTime.Today;  // جدولي: selected day
    private DateTime _sleepDay = DateTime.Today;  // النوم: selected day

    // ---- small UI builders -------------------------------------------------

    private static TextBlock PHead(string t) => new()
    {
        Text = t, FontSize = 15, FontWeight = FontWeights.Bold, Foreground = Brush("TextBrush"),
    };

    private static TextBlock PMuted(string t) => new()
    {
        Text = t, Foreground = Brush("MutedBrush"), FontSize = 12.5, TextWrapping = TextWrapping.Wrap,
        Margin = new Thickness(0, 6, 0, 0),
    };

    private static Border PCard(UIElement child) => new()
    {
        Background = Brush("CardBrush"), CornerRadius = new CornerRadius(14),
        Padding = new Thickness(16), Margin = new Thickness(0, 0, 0, 12), Child = child,
    };

    private Button Ghost(string content)
    {
        var b = new Button { Content = content };
        if (TryFindResource("GhostButton") is Style s) b.Style = s;
        return b;
    }

    private static TextBox Field(string text = "")
    {
        return new TextBox { Text = text, MinHeight = 32, VerticalContentAlignment = VerticalAlignment.Center };
    }

    private bool EnsureConfigured(StackPanel host)
    {
        if (_account.IsConfigured) return true;
        host.Children.Add(PCard(Stack(
            PHead("الإعداد ناقص"),
            PMuted("التطبيق مش لاقي إعدادات الخادم، فمش قادر يوصل لحسابك. ده بيتظبط وقت تجهيز النسخة."))));
        return false;
    }

    private static StackPanel Stack(params UIElement[] children)
    {
        var sp = new StackPanel();
        foreach (var c in children) sp.Children.Add(c);
        return sp;
    }

    // ---- account sign-in gate ---------------------------------------------

    private void RenderSignIn(StackPanel host, Action reRender)
    {
        var email = Field();
        var pass = new PasswordBox { MinHeight = 32, VerticalContentAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 8, 0, 0) };
        var error = new TextBlock
        {
            Foreground = Brush("DangerBrush"), TextWrapping = TextWrapping.Wrap,
            Margin = new Thickness(0, 8, 0, 0), Visibility = Visibility.Collapsed,
        };
        var signIn = new Button { Content = "دخول", Margin = new Thickness(0, 12, 0, 0), HorizontalAlignment = HorizontalAlignment.Left };

        signIn.Click += async (_, __) =>
        {
            error.Visibility = Visibility.Collapsed;
            var e = email.Text?.Trim() ?? "";
            var p = pass.Password ?? "";
            if (e.Length == 0 || p.Length == 0)
            {
                error.Text = "اكتبي الإيميل والباسورد."; error.Visibility = Visibility.Visible; return;
            }
            signIn.IsEnabled = false; signIn.Content = "بنسجّل دخولك…";
            var (ok, err) = await _account.SignInAsync(e, p);
            signIn.IsEnabled = true; signIn.Content = "دخول";
            if (ok) reRender();
            else { error.Text = err ?? "تعذّر تسجيل الدخول."; error.Visibility = Visibility.Visible; }
        };

        var body = Stack(
            PHead("سجّلي دخول حسابك"),
            PMuted("ده حسابك الشخصي للمهام والعادات والأفكار والجدول والنوم — نفس بياناتك اللي على التطبيق واللوحة. منفصل تمامًا عن التحكم في الجهاز."),
            new TextBlock { Text = "الإيميل", Margin = new Thickness(0, 14, 0, 4), Foreground = Brush("MutedBrush"), FontSize = 12 },
            email,
            new TextBlock { Text = "الباسورد", Margin = new Thickness(0, 10, 0, 4), Foreground = Brush("MutedBrush"), FontSize = 12 },
            pass,
            error,
            signIn);

        host.Children.Add(PCard(body));
    }

    private Border AccountHeader(Action reRender)
    {
        var dp = new DockPanel();
        var signOut = Ghost("تسجيل خروج");
        signOut.Click += (_, __) => { _account.SignOut(); reRender(); };
        DockPanel.SetDock(signOut, Dock.Left);
        dp.Children.Add(signOut);
        dp.Children.Add(new TextBlock
        {
            Text = "حسابك: " + (_account.Email ?? ""), VerticalAlignment = VerticalAlignment.Center,
            Foreground = Brush("MutedBrush"), FontSize = 12.5, TextTrimming = TextTrimming.CharacterEllipsis,
        });
        return new Border
        {
            Background = Brush("SurfaceMutedBrush"), CornerRadius = new CornerRadius(10),
            Padding = new Thickness(12, 8, 12, 8), Margin = new Thickness(0, 0, 0, 12), Child = dp,
        };
    }

    private static TextBlock Loading() => new()
    {
        Text = "بنحمّل بياناتك…", Foreground = Brush("MutedBrush"), Margin = new Thickness(2, 6, 0, 0),
    };

    private Border RetryCard(string message, Action retry)
    {
        var b = new Button { Content = "جرّبي تاني", Margin = new Thickness(0, 10, 0, 0), HorizontalAlignment = HorizontalAlignment.Left };
        b.Click += (_, __) => retry();
        return PCard(Stack(PHead("تعذّر التحميل"), PMuted(message), b));
    }

    // ---- الإنتاجية : tasks + habits ---------------------------------------

    private async void RenderProductivityTab()
    {
        var host = ProductivityPanel;
        host.Children.Clear();
        if (!EnsureConfigured(host)) return;
        if (!_account.IsSignedIn) { RenderSignIn(host, RenderProductivityTab); return; }

        host.Children.Add(AccountHeader(RenderProductivityTab));
        var loading = Loading();
        host.Children.Add(loading);

        var tasks = await _account.ListTasksAsync();
        var exs = await _account.ListExercisesAsync();
        host.Children.Remove(loading);

        // ----- Tasks card -----
        if (tasks is null)
        {
            host.Children.Add(RetryCard("مش قادرين نحمّل مهامك. اتأكدي من النت وجرّبي تاني.", RenderProductivityTab));
        }
        else
        {
            var tStack = new StackPanel();
            tStack.Children.Add(PHead("مهامي"));

            var addBox = Field();
            var addBtn = new Button { Content = "إضافة" };
            addBtn.Click += async (_, __) =>
            {
                var v = addBox.Text?.Trim();
                if (string.IsNullOrEmpty(v)) return;
                addBtn.IsEnabled = false;
                await _account.AddTaskAsync(v);
                RenderProductivityTab();
            };
            var addRow = new DockPanel { Margin = new Thickness(0, 12, 0, 6) };
            DockPanel.SetDock(addBtn, Dock.Left);
            addBtn.Margin = new Thickness(8, 0, 0, 0);
            addRow.Children.Add(addBtn);
            addRow.Children.Add(addBox);
            tStack.Children.Add(addRow);

            if (tasks.Count == 0)
                tStack.Children.Add(PMuted("مافيش مهام لسه. اكتبي أول مهمة فوق."));
            foreach (var t in tasks)
                tStack.Children.Add(TaskRowUi(t));

            host.Children.Add(PCard(tStack));
        }

        // ----- Habits card -----
        if (exs is null)
        {
            host.Children.Add(RetryCard("مش قادرين نحمّل عاداتك. جرّبي تاني.", RenderProductivityTab));
        }
        else
        {
            var hStack = new StackPanel();
            hStack.Children.Add(PHead("عاداتي وتماريني"));

            var nameBox = Field();
            var emojiBox = new TextBox { Text = "", Width = 46, MinHeight = 32, MaxLength = 2, HorizontalContentAlignment = HorizontalAlignment.Center, VerticalContentAlignment = VerticalAlignment.Center };
            var targetBox = new TextBox { Text = "1", Width = 48, MinHeight = 32, HorizontalContentAlignment = HorizontalAlignment.Center, VerticalContentAlignment = VerticalAlignment.Center };
            var periodCombo = new ComboBox { Width = 92, MinHeight = 32 };
            periodCombo.Items.Add(new ComboBoxItem { Content = "يومي", Tag = "daily", IsSelected = true });
            periodCombo.Items.Add(new ComboBoxItem { Content = "شهري", Tag = "monthly" });
            var addHab = new Button { Content = "إضافة" };
            addHab.Click += async (_, __) =>
            {
                var n = nameBox.Text?.Trim();
                if (string.IsNullOrEmpty(n)) return;
                int.TryParse(targetBox.Text?.Trim(), out var tgt);
                var period = (periodCombo.SelectedItem as ComboBoxItem)?.Tag as string ?? "daily";
                addHab.IsEnabled = false;
                await _account.AddExerciseAsync(n, emojiBox.Text, tgt <= 0 ? 1 : tgt, period);
                RenderProductivityTab();
            };
            var hAdd = new WrapPanel { Margin = new Thickness(0, 12, 0, 6) };
            hAdd.Children.Add(WrapCell("العادة", nameBox, 150));
            hAdd.Children.Add(WrapCell("رمز", emojiBox, 46));
            hAdd.Children.Add(WrapCell("الهدف", targetBox, 48));
            hAdd.Children.Add(WrapCell("التكرار", periodCombo, 92));
            addHab.Margin = new Thickness(0, 18, 0, 0);
            hAdd.Children.Add(addHab);
            hStack.Children.Add(hAdd);

            if (exs.Count == 0)
                hStack.Children.Add(PMuted("مافيش عادات لسه. ضيفي عادة زي «قراءة» أو «مياه» وحدّدي هدفها اليومي."));
            foreach (var x in exs)
                hStack.Children.Add(ExerciseRowUi(x));

            host.Children.Add(PCard(hStack));
        }
    }

    private static StackPanel WrapCell(string label, UIElement field, double width)
    {
        var sp = new StackPanel { Margin = new Thickness(0, 0, 8, 0), Width = width };
        sp.Children.Add(new TextBlock { Text = label, FontSize = 11, Foreground = Brush("MutedBrush"), Margin = new Thickness(0, 0, 0, 4) });
        sp.Children.Add(field);
        return sp;
    }

    private Border TaskRowUi(AccountClient.TaskRow t)
    {
        var dp = new DockPanel { Margin = new Thickness(0, 4, 0, 4) };

        var del = Ghost("حذف");
        del.Click += async (_, __) => { await _account.DeleteTaskAsync(t.Id); RenderProductivityTab(); };
        DockPanel.SetDock(del, Dock.Left);
        dp.Children.Add(del);

        var cb = new CheckBox
        {
            IsChecked = t.Done, Content = t.Title, VerticalAlignment = VerticalAlignment.Center,
            Foreground = Brush("TextBrush"),
        };
        cb.Click += async (_, __) => { await _account.SetTaskDoneAsync(t.Id, cb.IsChecked == true); RenderProductivityTab(); };
        dp.Children.Add(cb);

        return new Border
        {
            Background = Brush("SurfaceMutedBrush"), CornerRadius = new CornerRadius(9),
            Padding = new Thickness(12, 8, 12, 8), Margin = new Thickness(0, 0, 0, 6), Child = dp,
        };
    }

    private Border ExerciseRowUi(AccountClient.ExerciseRow x)
    {
        var dp = new DockPanel { Margin = new Thickness(0, 2, 0, 2) };

        var del = Ghost("حذف");
        del.Click += async (_, __) => { await _account.DeleteExerciseAsync(x.Id); RenderProductivityTab(); };
        DockPanel.SetDock(del, Dock.Left);
        dp.Children.Add(del);

        var plus = new Button { Content = "+", Width = 34, Margin = new Thickness(6, 0, 0, 0) };
        plus.Click += async (_, __) => { await _account.StepExerciseAsync(x.Id, x.Period, 1); RenderProductivityTab(); };
        DockPanel.SetDock(plus, Dock.Left);
        dp.Children.Add(plus);

        var minus = Ghost("−");
        minus.Width = 34; minus.Margin = new Thickness(6, 0, 0, 0);
        minus.Click += async (_, __) => { await _account.StepExerciseAsync(x.Id, x.Period, -1); RenderProductivityTab(); };
        DockPanel.SetDock(minus, Dock.Left);
        dp.Children.Add(minus);

        var done = x.Count >= x.Target;
        var count = new TextBlock
        {
            Text = $"{x.Count}/{x.Target}", VerticalAlignment = VerticalAlignment.Center,
            FontWeight = FontWeights.Bold, Margin = new Thickness(10, 0, 0, 0),
            Foreground = done ? Brush("SuccessBrush") : Brush("AccentBrush"),
        };
        DockPanel.SetDock(count, Dock.Left);
        dp.Children.Add(count);

        var title = (string.IsNullOrWhiteSpace(x.Emoji) ? "" : x.Emoji + " ") + x.Name
                    + (x.Period == "monthly" ? "  (شهري)" : "");
        dp.Children.Add(new TextBlock
        {
            Text = title, VerticalAlignment = VerticalAlignment.Center, Foreground = Brush("TextBrush"),
            TextTrimming = TextTrimming.CharacterEllipsis,
        });

        return new Border
        {
            Background = Brush("SurfaceMutedBrush"), CornerRadius = new CornerRadius(9),
            Padding = new Thickness(12, 8, 12, 8), Margin = new Thickness(0, 0, 0, 6), Child = dp,
        };
    }

    // ---- الأفكار : notes ---------------------------------------------------

    private async void RenderNotesTab()
    {
        var host = NotesPanel;
        host.Children.Clear();
        if (!EnsureConfigured(host)) return;
        if (!_account.IsSignedIn) { RenderSignIn(host, RenderNotesTab); return; }

        host.Children.Add(AccountHeader(RenderNotesTab));
        var loading = Loading();
        host.Children.Add(loading);

        var notes = await _account.ListNotesAsync();
        host.Children.Remove(loading);

        if (notes is null)
        {
            host.Children.Add(RetryCard("مش قادرين نحمّل أفكارك. جرّبي تاني.", RenderNotesTab));
            return;
        }

        // Add / edit form
        AccountClient.NoteRow? editing = null;
        if (_editingNoteId is not null)
            foreach (var n in notes) if (n.Id == _editingNoteId) editing = n;

        var titleBox = Field(editing?.Title ?? "");
        var bodyBox = new TextBox
        {
            Text = editing?.Body ?? "", AcceptsReturn = true, TextWrapping = TextWrapping.Wrap,
            MinHeight = 70, Margin = new Thickness(0, 8, 0, 0), VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
        };
        var save = new Button { Content = editing is null ? "إضافة فكرة" : "حفظ التعديل", Margin = new Thickness(0, 10, 0, 0), HorizontalAlignment = HorizontalAlignment.Left };
        save.Click += async (_, __) =>
        {
            var ti = titleBox.Text?.Trim() ?? "";
            var bo = bodyBox.Text ?? "";
            if (ti.Length == 0 && bo.Trim().Length == 0) return;
            save.IsEnabled = false;
            if (_editingNoteId is null) await _account.AddNoteAsync(ti, bo);
            else { await _account.UpdateNoteAsync(_editingNoteId, ti, bo); _editingNoteId = null; }
            RenderNotesTab();
        };
        var formChildren = Stack(
            PHead(editing is null ? "فكرة جديدة" : "تعديل فكرة"),
            new TextBlock { Text = "العنوان", Margin = new Thickness(0, 10, 0, 4), Foreground = Brush("MutedBrush"), FontSize = 12 },
            titleBox,
            bodyBox,
            save);
        if (editing is not null)
        {
            var cancel = Ghost("إلغاء التعديل");
            cancel.Margin = new Thickness(8, 10, 0, 0);
            cancel.Click += (_, __) => { _editingNoteId = null; RenderNotesTab(); };
            ((StackPanel)formChildren).Children.Add(cancel);
        }
        host.Children.Add(PCard(formChildren));

        if (notes.Count == 0)
        {
            host.Children.Add(PCard(PMuted("مافيش أفكار لسه. اكتبي أول فكرة فوق.")));
            return;
        }
        foreach (var n in notes)
            host.Children.Add(NoteCardUi(n));
    }

    private Border NoteCardUi(AccountClient.NoteRow n)
    {
        var header = new DockPanel();

        var del = Ghost("حذف");
        del.Click += async (_, __) => { await _account.DeleteNoteAsync(n.Id); if (_editingNoteId == n.Id) _editingNoteId = null; RenderNotesTab(); };
        DockPanel.SetDock(del, Dock.Left);
        header.Children.Add(del);

        var edit = Ghost("تعديل");
        edit.Margin = new Thickness(6, 0, 0, 0);
        edit.Click += (_, __) => { _editingNoteId = n.Id; RenderNotesTab(); };
        DockPanel.SetDock(edit, Dock.Left);
        header.Children.Add(edit);

        var pin = Ghost(n.Pinned ? "إلغاء التثبيت" : "تثبيت");
        pin.Margin = new Thickness(6, 0, 0, 0);
        pin.Click += async (_, __) => { await _account.SetNotePinnedAsync(n.Id, !n.Pinned); RenderNotesTab(); };
        DockPanel.SetDock(pin, Dock.Left);
        header.Children.Add(pin);

        header.Children.Add(new TextBlock
        {
            Text = (n.Pinned ? "📌 " : "") + (string.IsNullOrWhiteSpace(n.Title) ? "(بدون عنوان)" : n.Title),
            FontWeight = FontWeights.Bold, Foreground = Brush("TextBrush"),
            VerticalAlignment = VerticalAlignment.Center, TextTrimming = TextTrimming.CharacterEllipsis,
        });

        var body = Stack(header);
        if (!string.IsNullOrWhiteSpace(n.Body))
            body.Children.Add(new TextBlock
            {
                Text = n.Body, Foreground = Brush("MutedBrush"), TextWrapping = TextWrapping.Wrap,
                Margin = new Thickness(0, 8, 0, 0),
            });
        return PCard(body);
    }

    // ---- جدولي : plan_blocks for one day ----------------------------------

    private async void RenderPlanTab()
    {
        var host = PlanPanel;
        host.Children.Clear();
        if (!EnsureConfigured(host)) return;
        if (!_account.IsSignedIn) { RenderSignIn(host, RenderPlanTab); return; }

        host.Children.Add(AccountHeader(RenderPlanTab));
        host.Children.Add(DayPickerCard("اليوم", _planDay, d => { _planDay = d; RenderPlanTab(); }));

        var loading = Loading();
        host.Children.Add(loading);
        var blocks = await _account.ListPlanAsync(_planDay.ToString("yyyy-MM-dd"));
        host.Children.Remove(loading);

        if (blocks is null)
        {
            host.Children.Add(RetryCard("مش قادرين نحمّل جدول اليوم. جرّبي تاني.", RenderPlanTab));
            return;
        }

        // Add-block form
        var startBox = new TextBox { Text = "", Width = 72, MinHeight = 32, HorizontalContentAlignment = HorizontalAlignment.Center, VerticalContentAlignment = VerticalAlignment.Center };
        var endBox = new TextBox { Text = "", Width = 72, MinHeight = 32, HorizontalContentAlignment = HorizontalAlignment.Center, VerticalContentAlignment = VerticalAlignment.Center };
        var titleBox = Field();
        var err = new TextBlock { Foreground = Brush("DangerBrush"), TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 8, 0, 0), Visibility = Visibility.Collapsed };
        var add = new Button { Content = "إضافة", Margin = new Thickness(0, 18, 0, 0) };
        add.Click += async (_, __) =>
        {
            err.Visibility = Visibility.Collapsed;
            var t = titleBox.Text?.Trim() ?? "";
            if (t.Length == 0) { err.Text = "اكتبي عنوان للمهمة."; err.Visibility = Visibility.Visible; return; }
            if (!TryTime(startBox.Text, out var s) || !TryTime(endBox.Text, out var e))
            { err.Text = "اكتبي الوقت بالشكل ده: 14:30"; err.Visibility = Visibility.Visible; return; }
            add.IsEnabled = false;
            await _account.AddPlanAsync(_planDay.ToString("yyyy-MM-dd"), s, e, t);
            RenderPlanTab();
        };

        var form = new StackPanel();
        form.Children.Add(PHead("ضيفي فترة في اليوم"));
        var wrap = new WrapPanel { Margin = new Thickness(0, 12, 0, 0) };
        wrap.Children.Add(WrapCell("من", startBox, 72));
        wrap.Children.Add(WrapCell("لـ", endBox, 72));
        wrap.Children.Add(WrapCell("المهمة", titleBox, 170));
        wrap.Children.Add(add);
        form.Children.Add(wrap);
        form.Children.Add(err);
        host.Children.Add(PCard(form));

        if (blocks.Count == 0)
        {
            host.Children.Add(PCard(PMuted("مافيش فترات في اليوم ده لسه. ضيفي أول فترة فوق.")));
            return;
        }
        foreach (var b in blocks)
            host.Children.Add(PlanRowUi(b));
    }

    private Border PlanRowUi(AccountClient.PlanRow b)
    {
        var dp = new DockPanel { Margin = new Thickness(0, 2, 0, 2) };

        var del = Ghost("حذف");
        del.Click += async (_, __) => { await _account.DeletePlanAsync(b.Id); RenderPlanTab(); };
        DockPanel.SetDock(del, Dock.Left);
        dp.Children.Add(del);

        var time = new TextBlock
        {
            Text = Hm(b.Start) + " – " + Hm(b.End), VerticalAlignment = VerticalAlignment.Center,
            FontWeight = FontWeights.Bold, Foreground = Brush("AccentBrush"), Margin = new Thickness(0, 0, 10, 0),
        };
        DockPanel.SetDock(time, Dock.Left);
        dp.Children.Add(time);

        var cb = new CheckBox
        {
            IsChecked = b.Done, Content = b.Title, VerticalAlignment = VerticalAlignment.Center, Foreground = Brush("TextBrush"),
        };
        cb.Click += async (_, __) => { await _account.SetPlanDoneAsync(b.Id, cb.IsChecked == true); RenderPlanTab(); };
        dp.Children.Add(cb);

        return new Border
        {
            Background = Brush("SurfaceMutedBrush"), CornerRadius = new CornerRadius(9),
            Padding = new Thickness(12, 8, 12, 8), Margin = new Thickness(0, 0, 0, 6), Child = dp,
        };
    }

    // ---- النوم : sleep_logs for one day -----------------------------------

    private async void RenderSleepTab()
    {
        var host = SleepPanel;
        host.Children.Clear();
        if (!EnsureConfigured(host)) return;
        if (!_account.IsSignedIn) { RenderSignIn(host, RenderSleepTab); return; }

        host.Children.Add(AccountHeader(RenderSleepTab));
        host.Children.Add(DayPickerCard("ليلة", _sleepDay, d => { _sleepDay = d; RenderSleepTab(); }));

        var loading = Loading();
        host.Children.Add(loading);
        var sleep = await _account.GetSleepAsync(_sleepDay.ToString("yyyy-MM-dd"));
        host.Children.Remove(loading);

        if (sleep is null)
        {
            host.Children.Add(RetryCard("مش قادرين نحمّل بيانات النوم. جرّبي تاني.", RenderSleepTab));
            return;
        }

        var hoursBox = new TextBox { Text = (sleep.Minutes / 60).ToString(), Width = 64, MinHeight = 32, HorizontalContentAlignment = HorizontalAlignment.Center, VerticalContentAlignment = VerticalAlignment.Center };
        var minsBox = new TextBox { Text = (sleep.Minutes % 60).ToString(), Width = 64, MinHeight = 32, HorizontalContentAlignment = HorizontalAlignment.Center, VerticalContentAlignment = VerticalAlignment.Center };

        var quality = new ComboBox { Width = 92, MinHeight = 32 };
        quality.Items.Add(new ComboBoxItem { Content = "—", Tag = "" });
        for (int i = 1; i <= 5; i++)
            quality.Items.Add(new ComboBoxItem { Content = i + " ★", Tag = i.ToString() });
        quality.SelectedIndex = sleep.Quality is >= 1 and <= 5 ? sleep.Quality.Value : 0;

        var noteBox = new TextBox
        {
            Text = sleep.Note, AcceptsReturn = true, TextWrapping = TextWrapping.Wrap, MinHeight = 60,
            Margin = new Thickness(0, 8, 0, 0), VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
        };

        var saved = new TextBlock { Foreground = Brush("SuccessBrush"), Margin = new Thickness(0, 10, 0, 0), Visibility = Visibility.Collapsed };
        var save = new Button { Content = "حفظ", Margin = new Thickness(0, 12, 0, 0), HorizontalAlignment = HorizontalAlignment.Left };
        save.Click += async (_, __) =>
        {
            int.TryParse(hoursBox.Text?.Trim(), out var h);
            int.TryParse(minsBox.Text?.Trim(), out var m);
            var total = Math.Clamp(h * 60 + m, 0, 1440);
            var qTag = (quality.SelectedItem as ComboBoxItem)?.Tag as string ?? "";
            int? q = int.TryParse(qTag, out var qi) ? qi : null;
            save.IsEnabled = false; save.Content = "بنحفظ…";
            var ok = await _account.SaveSleepAsync(_sleepDay.ToString("yyyy-MM-dd"), total, q, noteBox.Text ?? "");
            save.IsEnabled = true; save.Content = "حفظ";
            if (ok) { saved.Text = "اتحفظ ✓"; saved.Foreground = Brush("SuccessBrush"); saved.Visibility = Visibility.Visible; }
            else { saved.Text = "تعذّر الحفظ، جرّبي تاني."; saved.Foreground = Brush("DangerBrush"); saved.Visibility = Visibility.Visible; }
        };

        var body = new StackPanel();
        body.Children.Add(PHead("نومك في الليلة دي"));
        var row = new WrapPanel { Margin = new Thickness(0, 12, 0, 0) };
        row.Children.Add(WrapCell("ساعات", hoursBox, 64));
        row.Children.Add(WrapCell("دقايق", minsBox, 64));
        row.Children.Add(WrapCell("الجودة", quality, 92));
        body.Children.Add(row);
        body.Children.Add(new TextBlock { Text = "ملاحظة", Margin = new Thickness(0, 10, 0, 4), Foreground = Brush("MutedBrush"), FontSize = 12 });
        body.Children.Add(noteBox);
        body.Children.Add(save);
        body.Children.Add(saved);
        host.Children.Add(PCard(body));
    }

    // ---- shared helpers for plan/sleep ------------------------------------

    private Border DayPickerCard(string label, DateTime value, Action<DateTime> onChange)
    {
        var dp = new DockPanel();
        var picker = new DatePicker { SelectedDate = value, Width = 160 };
        picker.SelectedDateChanged += (_, __) => { if (picker.SelectedDate is DateTime d) onChange(d.Date); };
        DockPanel.SetDock(picker, Dock.Left);
        dp.Children.Add(picker);
        dp.Children.Add(new TextBlock
        {
            Text = label, VerticalAlignment = VerticalAlignment.Center, Foreground = Brush("MutedBrush"),
            FontSize = 12.5, Margin = new Thickness(0, 0, 10, 0),
        });
        return new Border
        {
            Background = Brush("SurfaceMutedBrush"), CornerRadius = new CornerRadius(10),
            Padding = new Thickness(12, 8, 12, 8), Margin = new Thickness(0, 0, 0, 12), Child = dp,
        };
    }

    /// Parse "HH:mm" (or "H:mm") into a "HH:mm" string; false if invalid.
    private static bool TryTime(string? text, out string value)
    {
        value = "";
        var t = text?.Trim() ?? "";
        if (!TimeSpan.TryParse(t, out var ts) || ts < TimeSpan.Zero || ts >= TimeSpan.FromDays(1)) return false;
        value = $"{ts.Hours:D2}:{ts.Minutes:D2}";
        return true;
    }

    /// Trim a "HH:mm:ss" time from the server to "HH:mm" for display.
    private static string Hm(string t)
        => t.Length >= 5 ? t.Substring(0, 5) : t;
}
