using System;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;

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
    private string? _editingNoteId; // notes: which note the top form is editing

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

    // ---- جدولي / النوم : coming in the next update -------------------------

    private void RenderPlanTab() => RenderComingSoon(PlanPanel, RenderPlanTab,
        "جدولي", "تنظيم يومك بالساعات — جايّ في التحديث الجاي القريب، وهيتربط بنفس جدولك اللي على اللوحة.");

    private void RenderSleepTab() => RenderComingSoon(SleepPanel, RenderSleepTab,
        "النوم", "ساعات نومك وجودته — جايّ في التحديث الجاي القريب، وهيتربط بنفس بيانات النوم اللي على اللوحة.");

    private void RenderComingSoon(StackPanel host, Action reRender, string title, string note)
    {
        host.Children.Clear();
        if (!EnsureConfigured(host)) return;
        if (!_account.IsSignedIn) { RenderSignIn(host, reRender); return; }
        host.Children.Add(AccountHeader(reRender));
        host.Children.Add(PCard(Stack(PHead(title + " 🔜"), PMuted(note))));
    }
}
