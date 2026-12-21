using System;
using System.Collections.ObjectModel;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using ControlMe.Agent.Core;
using ControlMe.Agent.Services;
using Microsoft.Win32;
using QRCoder;

namespace ControlMe.Agent;

/// <summary>
/// Mahameho 2.0 managed-device window (Arabic, RTL). A sidebar-navigated,
/// Windows-11-style shell with seven sections (Home, Usage, Applications,
/// Focus, Activity, Permissions, Settings) over the Bright Fire × Dark Neon
/// identity. All behaviour is real and wired to the running AgentService —
/// nothing here is a mock. Until the device is paired, the Link view is
/// shown instead of the shell. Closing the window minimises to the tray;
/// the agent keeps running.
/// </summary>
public partial class MainWindow : Window
{
    private readonly AgentService _service;
    private readonly SupabaseClient _supabase;
    private readonly AgentConfig _config;
    private readonly AgentLogger _logger;

    private readonly List<InstalledAppView> _appsAll = new();
    private readonly ObservableCollection<InstalledAppView> _appsView = new();

    private System.Windows.Forms.NotifyIcon? _tray;
    private bool _reallyClose;
    private bool _navReady;
    private string _currentPage = "home";

    private SupabaseClient.PairStartResult? _pair;
    private CancellationTokenSource? _pairCts;
    private readonly DispatcherTimer _uiTimer;

    public MainWindow(AgentService service, SupabaseClient supabase, AgentConfig config, AgentLogger logger)
    {
        InitializeComponent();
        _service = service;
        _supabase = supabase;
        _config = config;
        _logger = logger;

        AppsList.ItemsSource = _appsView;

        _togglesLoading = true;
        ScreenShareToggle.IsChecked = _config.ScreenShareEnabled;
        RemoteInputToggle.IsChecked = _config.RemoteInputEnabled;
        StartupToggle.IsChecked = IsStartupEnabled();
        _togglesLoading = false;
        _service.SetScreenShareConsent(ScreenShareToggle.IsChecked == true);
        _service.SetRemoteInputConsent(RemoteInputToggle.IsChecked == true);

        VersionText.Text = "v" + (System.Reflection.Assembly.GetExecutingAssembly()
                                    .GetName().Version?.ToString() ?? "?");
        UpdateThemeToggleGlyph();

        _logger.LineLogged += line => Dispatcher.Invoke(() =>
        {
            LogList.Items.Add(line);
            if (LogList.Items.Count > 300) LogList.Items.RemoveAt(0);
            if (LogList.Items.Count > 0) LogList.ScrollIntoView(LogList.Items[^1]);
        });
        _service.StatusChanged += s => Dispatcher.Invoke(() => SetStatus(s));
        _service.CommandExecuted += (type, ok) => Dispatcher.Invoke(() => AddCmdLog(type, ok));

        SetupTray();
        RefreshLinkPanels();

        Loaded += async (_, _) =>
        {
            _navReady = true;
            if (DeviceTokenStore.HasToken) await RefreshAppsAsync();
            else await StartPairingAsync();
            await CheckForUpdateAsync();
            RenderLive();
        };

        // Keep live cards fresh, like the dashboard.
        _uiTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(5) };
        _uiTimer.Tick += (_, _) => RenderLive();
        _uiTimer.Start();
    }

    // =====================================================================
    // Navigation
    // =====================================================================

    private static readonly Dictionary<string, (string Title, string Sub)> PageMeta = new()
    {
        ["home"]     = ("نظرة عامة", "حالة الجهاز وملخّص اليوم"),
        ["productivity"] = ("الإنتاجية", "مهامك وعاداتك وتمارينك"),
        ["notes"]    = ("الأفكار", "أفكارك وملاحظاتك السريعة"),
        ["plan"]     = ("جدولي", "خطة يومك ومواعيدك"),
        ["sleep"]    = ("النوم", "مواعيد نومك وروتين قبل النوم"),
        ["usage"]    = ("التحليلات", "وقت الكمبيوتر والبرامج بالتفصيل"),
        ["apps"]     = ("البرامج", "البرامج المثبتة وحالتها"),
        ["focus"]    = ("التركيز", "جلسات التركيز والحظر المفعّل"),
        ["activity"] = ("سجل النشاط", "الأوامر والأحداث على الجهاز"),
        ["diag"]     = ("اتصال وتشخيص", "صحة الاتصال والتوكن وفحوصات آمنة"),
        ["perms"]    = ("الأذونات", "مشاركة الشاشة والتحكم عن بُعد"),
        ["settings"] = ("الإعدادات", "المظهر والتفضيلات والحساب"),
    };

    private void Nav_Checked(object sender, RoutedEventArgs e)
    {
        if (!_navReady) return;
        var rb = (RadioButton)sender;
        var page =
            rb == NavHome ? "home" :
            rb == NavProductivity ? "productivity" :
            rb == NavNotes ? "notes" :
            rb == NavPlan ? "plan" :
            rb == NavSleep ? "sleep" :
            rb == NavUsage ? "usage" :
            rb == NavFocus ? "focus" : "settings";
        ShowPage(page);
    }

    // The current Settings sub-section (البرامج / سجل النشاط / اتصال وتشخيص /
    // الأذونات moved in here as sub-tabs; "sgeneral" is the main settings).
    private string _settingsSub = "sgeneral";

    private void HideAllPages()
    {
        PageHome.Visibility = Visibility.Collapsed;
        PageTools.Visibility = Visibility.Collapsed;
        PageUsage.Visibility = Visibility.Collapsed;
        PageApps.Visibility = Visibility.Collapsed;
        PageFocus.Visibility = Visibility.Collapsed;
        PageActivity.Visibility = Visibility.Collapsed;
        PageDiag.Visibility = Visibility.Collapsed;
        PagePerms.Visibility = Visibility.Collapsed;
        PageSettings.Visibility = Visibility.Collapsed;
    }

    private static void Animate(FrameworkElement view) =>
        view.BeginAnimation(OpacityProperty,
            new DoubleAnimation(0, 1, new Duration(TimeSpan.FromMilliseconds(170))));

    private void ShowPage(string page)
    {
        _currentPage = page;
        HideAllPages();

        if (page == "settings")
        {
            SettingsTabBar.Visibility = Visibility.Visible;
            if (PageMeta.TryGetValue("settings", out var sm))
            {
                PageTitleText.Text = sm.Title;
                PageSubText.Text = sm.Sub;
            }
            SubGeneral.IsChecked = true;      // land on the main settings tab
            ShowSettingsSub("sgeneral");       // ensure content shows even if already checked
            return;
        }

        SettingsTabBar.Visibility = Visibility.Collapsed;

        var view = page switch
        {
            "home" => (FrameworkElement)PageHome,
            "productivity" or "notes" or "plan" or "sleep" => PageTools,
            "usage" => PageUsage,
            "focus" => PageFocus,
            _ => PageHome,
        };
        view.Visibility = Visibility.Visible;

        if (PageMeta.TryGetValue(page, out var meta))
        {
            PageTitleText.Text = meta.Title;
            PageSubText.Text = meta.Sub;
        }

        switch (page)
        {
            case "home": RenderHome(); break;
            case "productivity": case "notes": case "plan": case "sleep": ShowToolsPage(page); break;
            case "usage": RenderUsage(); break;
            case "focus": RenderFocus(); break;
        }

        Animate(view);
    }

    private void SettingsSub_Checked(object sender, RoutedEventArgs e)
    {
        if (!_navReady) return;
        var rb = (RadioButton)sender;
        var sub = rb == SubApps ? "apps"
            : rb == SubActivity ? "activity"
            : rb == SubDiag ? "diag"
            : rb == SubPerms ? "perms" : "sgeneral";
        ShowSettingsSub(sub);
    }

    private void ShowSettingsSub(string sub)
    {
        _settingsSub = sub;
        PageSettings.Visibility = Visibility.Collapsed;
        PageApps.Visibility = Visibility.Collapsed;
        PageActivity.Visibility = Visibility.Collapsed;
        PageDiag.Visibility = Visibility.Collapsed;
        PagePerms.Visibility = Visibility.Collapsed;

        FrameworkElement view = sub switch
        {
            "apps" => PageApps,
            "activity" => PageActivity,
            "diag" => PageDiag,
            "perms" => PagePerms,
            _ => PageSettings,
        };
        view.Visibility = Visibility.Visible;

        switch (sub)
        {
            case "apps": RebuildAppsView(); break;
            case "diag": RenderDiag(); break;
            case "perms": RefreshPermsUI(); break;
        }

        Animate(view);
    }

    // =====================================================================
    // Productivity sections (الإنتاجية / الأفكار / جدولي / النوم) — each its
    // own native tab, all served by ONE shared WebView2 that hosts the same
    // tested web suite. We hide the web app's own sidebar/nav so the native
    // tabs drive it, and switch section by calling its showPage(). The
    // WebView2 runtime ships with Windows 10/11; if it is missing we offer
    // the browser instead (never pretend it loaded).
    // =====================================================================

    private const string ToolsUrl = "https://controlme-dashboard.vercel.app/";
    private bool _toolsInit;
    private string _pendingToolsPage = "productivity";

    private async void ShowToolsPage(string webPage)
    {
        _pendingToolsPage = webPage;

        if (!_toolsInit)
        {
            _toolsInit = true;
            try
            {
                await ToolsWeb.EnsureCoreWebView2Async();
                ToolsWeb.CoreWebView2.NavigationCompleted += async (_, __) =>
                {
                    await HideWebChromeAsync();
                    await GotoToolsSectionAsync(_pendingToolsPage);
                };
                ToolsFallback.Visibility = Visibility.Collapsed;
                ToolsWeb.Visibility = Visibility.Visible;
                ToolsWeb.Source = new Uri(ToolsUrl);
            }
            catch
            {
                // Runtime missing or failed to start — let her use the browser.
                _toolsInit = false;
                ToolsWeb.Visibility = Visibility.Collapsed;
                ToolsFallback.Visibility = Visibility.Visible;
            }
            return;
        }

        // Already loaded — just switch the section.
        await GotoToolsSectionAsync(webPage);
    }

    /// Hide the web app's own sidebar, bottom-nav and topbar so the native
    /// tabs are the only navigation; the content area then fills the pane.
    private async Task HideWebChromeAsync()
    {
        const string css = ".sidebar,.mobnav,.topbar{display:none!important}";
        var js =
            "(function(){var s=document.getElementById('cm-native');" +
            "if(!s){s=document.createElement('style');s.id='cm-native';document.head.appendChild(s);}" +
            "s.textContent=" + System.Text.Json.JsonSerializer.Serialize(css) + ";})();";
        try { await ToolsWeb.CoreWebView2.ExecuteScriptAsync(js); } catch { }
    }

    /// Ask the web app to open a section (no-op before sign-in, which is fine).
    private async Task GotoToolsSectionAsync(string webPage)
    {
        var js = "window.showPage && showPage(" + System.Text.Json.JsonSerializer.Serialize(webPage) + ");";
        try { await ToolsWeb.CoreWebView2.ExecuteScriptAsync(js); } catch { }
    }

    private void OpenToolsInBrowser_Click(object sender, RoutedEventArgs e)
    {
        try
        {
            System.Diagnostics.Process.Start(
                new System.Diagnostics.ProcessStartInfo(ToolsUrl) { UseShellExecute = true });
        }
        catch { /* nothing more we can do from here */ }
    }

    // =====================================================================
    // Live rendering (timer + status changes)
    // =====================================================================

    private void RenderLive()
    {
        if (!DeviceTokenStore.HasToken) return;
        switch (_currentPage)
        {
            case "home": RenderHome(); break;
            case "usage": RenderUsage(); break;
            case "focus": RenderFocus(); break;
            case "settings":
                if (_settingsSub == "diag") RenderDiag();
                else if (_settingsSub == "perms") RefreshPermsUI();
                break;
        }
    }

    private static string FmtDur(long sec)
    {
        if (sec < 60) return $"{sec} ث";
        var h = sec / 3600; var m = (sec % 3600) / 60;
        if (h > 0) return m > 0 ? $"{h} س {m} د" : $"{h} س";
        return $"{m} د";
    }

    private void RenderHome()
    {
        var u = _service.Usage;
        var today = u.TodayKey();
        HomeTotalText.Text = FmtDur(u.TotalSeconds(today));
        HomeUnlocksText.Text = u.UnlocksFor(today).ToString();
        HomeBlockedText.Text = u.BlockedTotalFor(today).ToString();

        HomeTopPanel.Children.Clear();
        var top = u.TopApps(today, 4);
        if (top.Count == 0)
            HomeTopPanel.Children.Add(new TextBlock
            {
                Text = "لسه مافيش استخدام متسجّل النهارده.",
                Foreground = Brush("MutedBrush"),
                FontSize = 12.5,
            });
        else
        {
            var max = Math.Max(1, top.Max(a => a.Seconds));
            foreach (var (_, label, seconds) in top)
                HomeTopPanel.Children.Add(AppBarRow(label, seconds, max, "GradPinkOrange"));
        }
    }

    private void RenderUsage()
    {
        var u = _service.Usage;
        var today = u.TodayKey();
        var total = u.TotalSeconds(today);

        UsageTotalText.Text = FmtDur(total);
        UsageUnlocksText.Text = u.UnlocksFor(today).ToString();
        UsageOpensText.Text = u.OpensTotalFor(today).ToString();

        // 7-day bars
        var week = u.LastDays(7);
        var weekMax = Math.Max(1, week.Max(d => d.Seconds));
        UsageWeekPanel.Children.Clear();
        string[] wd = { "أحد", "اتنين", "تلات", "أربع", "خميس", "جمعة", "سبت" };
        foreach (var (day, seconds) in week)
        {
            var dow = DateTime.TryParse(day, out var dt) ? wd[(int)dt.DayOfWeek] : "";
            UsageWeekPanel.Children.Add(ColumnBar(dow, seconds, weekMax, day == today, 30, 104, FmtDur(seconds)));
        }

        // 24-hour histogram
        var hourly = u.HourlyFor(today);
        var hourMax = Math.Max(1, hourly.Max());
        UsageHourPanel.Children.Clear();
        for (var hr = 0; hr < 24; hr++)
        {
            var label = (hr % 6 == 0) ? hr.ToString("00") : "";
            UsageHourPanel.Children.Add(ColumnBar(label, hourly[hr], hourMax, false, 11, 78, $"{hr:00}:00 — {FmtDur(hourly[hr])}"));
        }

        // Top apps
        UsageTopPanel.Children.Clear();
        var top = u.TopApps(today, 8);
        var topMax = top.Count > 0 ? Math.Max(1, top.Max(a => a.Seconds)) : 1;
        foreach (var (key, label, seconds) in top)
        {
            UsageTopPanel.Children.Add(AppBarRow(label, seconds, topMax, "GradPurpleBlue"));
            foreach (var (dLabel, dSec) in u.TopDetails(today, key, 3))
                UsageTopPanel.Children.Add(DetailLine(dLabel, dSec));
        }

        var anyData = total > 0 || week.Any(d => d.Seconds > 0);
        UsageEmpty.Visibility = anyData ? Visibility.Collapsed : Visibility.Visible;
    }

    private void RenderFocus()
    {
        FocusActivePanel.Children.Clear();
        FocusSchedPanel.Children.Clear();
        var rules = _service.Rules;
        var activeCount = 0;
        var schedCount = 0;

        foreach (var r in rules)
        {
            if (!r.Blocked) continue;
            var name = !string.IsNullOrWhiteSpace(r.DisplayName) ? r.DisplayName : r.Executable;
            if (string.IsNullOrWhiteSpace(name)) continue;

            if (r.IsActiveNow)
            {
                string sub;
                if (r.BlockedUntil is { } until)
                {
                    var left = until - DateTimeOffset.Now;
                    sub = left > TimeSpan.Zero
                        ? $"قفل مؤقت — باقي {FmtDur((long)left.TotalSeconds)}"
                        : "محظور الآن";
                }
                else sub = "محظور الآن";
                FocusActivePanel.Children.Add(FocusRow(name, sub, true));
                activeCount++;
            }
            else if (r.BlockedUntil is not null || r.ActiveDays is not null ||
                     r.AllowedFrom is not null || r.AllowedUntil is not null)
            {
                FocusSchedPanel.Children.Add(FocusRow(name, ScheduleText(r), false));
                schedCount++;
            }
        }

        FocusActiveHead.Visibility = activeCount > 0 ? Visibility.Visible : Visibility.Collapsed;
        FocusSchedHead.Visibility = schedCount > 0 ? Visibility.Visible : Visibility.Collapsed;
        FocusEmpty.Visibility = (activeCount + schedCount) == 0 ? Visibility.Visible : Visibility.Collapsed;
    }

    private static string ScheduleText(AppRule r)
    {
        if (r.ActiveDays is { Count: > 0 })
        {
            string[] iso = { "", "اتنين", "تلات", "أربع", "خميس", "جمعة", "سبت", "أحد" };
            var days = string.Join("، ", r.ActiveDays.OrderBy(d => d).Select(d => iso[d]));
            return $"محظور حسب جدول من اللوحة — أيام: {days}";
        }
        return "محظور حسب جدول من لوحة التحكم";
    }

    private void RefreshPermsUI()
    {
        var sharing = _service.IsScreenSharing;
        PermActiveBanner.Visibility = sharing ? Visibility.Visible : Visibility.Collapsed;
        PermActiveText.Text = _service.IsRemoteInputOn
            ? "جلسة نشطة — مشاركة شاشة + تحكم بالماوس والكيبورد"
            : "جلسة مشاركة شاشة نشطة";
    }

    // ---- chart primitives (gradient-filled, theme-aware) ----

    private static StackPanel AppBarRow(string label, long seconds, long max, string gradKey)
    {
        var holder = new StackPanel { Margin = new Thickness(0, 6, 0, 6) };
        var head = new DockPanel();
        var dur = new TextBlock { Text = FmtDur(seconds), Foreground = Brush("MutedBrush"), FontWeight = FontWeights.SemiBold, FontSize = 12.5 };
        DockPanel.SetDock(dur, Dock.Left);
        head.Children.Add(dur);
        head.Children.Add(new TextBlock { Text = label, TextTrimming = TextTrimming.CharacterEllipsis, Foreground = Brush("TextBrush") });
        holder.Children.Add(head);

        var track = new Border
        {
            Height = 9, CornerRadius = new CornerRadius(5),
            Background = Brush("SurfaceMutedBrush"), Margin = new Thickness(0, 6, 0, 0),
        };
        var grid = new Grid { Margin = new Thickness(0, 6, 0, 0) };
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(Math.Max(1, seconds), GridUnitType.Star) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(Math.Max(0, max - seconds), GridUnitType.Star) });
        var fill = new Border { Height = 9, CornerRadius = new CornerRadius(5), Background = BrushOf(gradKey) };
        Grid.SetColumn(fill, 0);
        grid.Children.Add(fill);
        holder.Children.Remove(track);
        holder.Children.Add(grid);
        return holder;
    }

    /// <summary>A small indented sub-line under an app bar, showing one
    /// activity (window title) and its time — e.g. "فيسبوك — ٥ د".</summary>
    private static FrameworkElement DetailLine(string label, long seconds)
    {
        var dp = new DockPanel { Margin = new Thickness(18, 0, 0, 7) };
        var dur = new TextBlock
        {
            Text = FmtDur(seconds), Foreground = Brush("MutedBrush"),
            FontSize = 11, VerticalAlignment = VerticalAlignment.Center,
        };
        DockPanel.SetDock(dur, Dock.Left);
        dp.Children.Add(dur);
        dp.Children.Add(new TextBlock
        {
            Text = "• " + label, Foreground = Brush("MutedBrush"), FontSize = 11,
            TextTrimming = TextTrimming.CharacterEllipsis, Margin = new Thickness(8, 0, 0, 0),
            VerticalAlignment = VerticalAlignment.Center,
        });
        return dp;
    }

    private static Grid ColumnBar(string label, long value, long max, bool highlight,
                                  double width, double maxHeight, string tip)
    {
        var g = new Grid { Width = width, Margin = new Thickness(3, 0, 3, 0) };
        g.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
        g.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        var area = new Grid { VerticalAlignment = VerticalAlignment.Bottom };
        var bar = new Border
        {
            Width = Math.Max(8, width - 10),
            Height = Math.Max(4, (double)value / max * maxHeight),
            VerticalAlignment = VerticalAlignment.Bottom,
            CornerRadius = new CornerRadius(6),
            Background = highlight ? BrushOf("GradPinkOrange") : Brush("SurfaceMutedBrush"),
            ToolTip = tip,
        };
        area.Children.Add(bar);
        Grid.SetRow(area, 0);
        g.Children.Add(area);
        var lbl = new TextBlock
        {
            Text = label, FontSize = 10.5, Foreground = Brush("MutedBrush"),
            HorizontalAlignment = HorizontalAlignment.Center, Margin = new Thickness(0, 5, 0, 0),
        };
        Grid.SetRow(lbl, 1);
        g.Children.Add(lbl);
        return g;
    }

    private Border FocusRow(string name, string sub, bool active)
    {
        var card = new Border
        {
            Background = Brush("CardBrush"),
            BorderBrush = Brush("LineBrush"),
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(14),
            Padding = new Thickness(14, 12, 14, 12),
            Margin = new Thickness(0, 0, 0, 8),
        };
        var grid = new Grid();
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        var dot = new Border
        {
            Width = 38, Height = 38, CornerRadius = new CornerRadius(10),
            Background = active ? Brush("DangerSoftBrush") : Brush("SurfaceMutedBrush"),
        };
        dot.Child = new TextBlock
        {
            Text = "\uE72E", FontFamily = IconFont(),
            Foreground = active ? Brush("DangerBrush") : Brush("MutedBrush"),
            HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center, FontSize = 16,
        };
        Grid.SetColumn(dot, 0);
        grid.Children.Add(dot);
        var text = new StackPanel { Margin = new Thickness(12, 0, 0, 0), VerticalAlignment = VerticalAlignment.Center };
        text.Children.Add(new TextBlock { Text = name, FontWeight = FontWeights.SemiBold, Foreground = Brush("TextBrush"), TextTrimming = TextTrimming.CharacterEllipsis });
        text.Children.Add(new TextBlock { Text = sub, FontSize = 11.5, Foreground = Brush("MutedBrush"), Margin = new Thickness(0, 2, 0, 0) });
        Grid.SetColumn(text, 1);
        grid.Children.Add(text);
        card.Child = grid;
        return card;
    }

    private static System.Windows.Media.FontFamily IconFont()
        => (System.Windows.Media.FontFamily)Application.Current.Resources["IconFont"];
    private static SolidColorBrush Brush(string key)
        => (SolidColorBrush)Application.Current.Resources[key];
    private static System.Windows.Media.Brush BrushOf(string key)
        => (System.Windows.Media.Brush)Application.Current.Resources[key];

    // =====================================================================
    // Connection & Diagnostics
    // =====================================================================

    private void RenderDiag()
    {
        DiagRepairBanner.Visibility =
            _service.Status == AgentStatus.AuthRejected ? Visibility.Visible : Visibility.Collapsed;

        DiagStatusPanel.Children.Clear();

        var statusText = _service.Status switch
        {
            AgentStatus.Connected => "متصل ✓",
            AgentStatus.Offline => "غير متصل",
            AgentStatus.AuthRejected => "الربط مرفوض — التوكن مش معروف للخادم",
            AgentStatus.Error => "فيه مشكلة في الاتصال",
            _ => "جارٍ البدء…",
        };
        var statusBrush = _service.Status == AgentStatus.Connected ? "SuccessBrush"
            : _service.Status is AgentStatus.AuthRejected or AgentStatus.Error ? "DangerBrush"
            : "WarnBrush";

        DiagStatusPanel.Children.Add(DiagRow("حالة الوكيل", statusText, statusBrush));
        DiagStatusPanel.Children.Add(DiagRow("حالة المصادقة",
            _service.Status == AgentStatus.AuthRejected ? "مرفوضة (401) — أعيدي الربط"
            : _service.LastHeartbeatOkAt is not null ? "مقبولة"
            : "لسه ما اتأكدتش",
            _service.Status == AgentStatus.AuthRejected ? "DangerBrush" : null));
        DiagStatusPanel.Children.Add(DiagRow("التوكن محفوظ على الجهاز", DeviceTokenStore.HasToken ? "نعم" : "لا"));
        DiagStatusPanel.Children.Add(DiagRow("خادم الـbackend", _supabase.BackendHost));
        DiagStatusPanel.Children.Add(DiagRow("اسم الجهاز", Environment.MachineName));
        DiagStatusPanel.Children.Add(DiagRow("نسخة الوكيل", SupabaseClient.AgentVersion));
        DiagStatusPanel.Children.Add(DiagRow("آخر نبضة ناجحة", Ago(_service.LastHeartbeatOkAt)));
        DiagStatusPanel.Children.Add(DiagRow("آخر مزامنة ناجحة", Ago(_service.LastSyncOkAt)));
        DiagStatusPanel.Children.Add(DiagRow("أوامر معلّقة (آخر فحص ناجح)",
            _service.LastPendingCommandCount < 0 ? "لسه مافيش فحص ناجح"
            : _service.LastPendingCommandCount.ToString()));
    }

    private FrameworkElement DiagRow(string label, string value, string? valueBrush = null)
    {
        var g = new Grid { Margin = new Thickness(0, 0, 0, 9) };
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        var l = new TextBlock { Text = label, Foreground = Brush("MutedBrush"), FontSize = 12.5 };
        Grid.SetColumn(l, 0);
        var v = new TextBlock
        {
            Text = value,
            FontWeight = FontWeights.SemiBold,
            FontSize = 13,
            HorizontalAlignment = System.Windows.HorizontalAlignment.Left,
            TextTrimming = TextTrimming.CharacterEllipsis,
        };
        if (valueBrush is not null) v.Foreground = Brush(valueBrush);
        Grid.SetColumn(v, 1);
        g.Children.Add(l);
        g.Children.Add(v);
        return g;
    }

    private static string Ago(DateTimeOffset? t)
    {
        if (t is null) return "ماحصلتش بعد";
        var d = DateTimeOffset.Now - t.Value;
        if (d.TotalSeconds < 60) return "من ثواني";
        if (d.TotalMinutes < 60) return $"من {(int)d.TotalMinutes} د";
        if (d.TotalHours < 24) return $"من {(int)d.TotalHours} س";
        return t.Value.ToString("yyyy-MM-dd HH:mm");
    }

    private async void TestConn_Click(object sender, RoutedEventArgs e)
    {
        DiagResultBox.Visibility = Visibility.Visible;
        DiagTestResult.Text = "جارٍ اختبار الاتصال بالخادم…";
        var ok = await _service.TestConnectionAsync();
        DiagTestResult.Text = ok
            ? $"✓ الخادم ردّ وأكّد النبضة ({DateTime.Now:HH:mm:ss}). الاتصال والتوكن سليمين."
            : "✗ الخادم ما أكّدش النبضة. لو الحالة «الربط اترفض» يبقى التوكن مش معروف للخادم الحالي — أعيدي الربط. غير كده اتأكدي إن النت شغّال.";
        RenderDiag();
    }

    private void RefreshDiag_Click(object sender, RoutedEventArgs e) => RenderDiag();

    private async void Repair_Click(object sender, RoutedEventArgs e)
    {
        _service.BeginRepair();
        DiagResultBox.Visibility = Visibility.Collapsed;
        RefreshLinkPanels();
        await StartPairingAsync();
    }

    private void ExportDiag_Click(object sender, RoutedEventArgs e)
    {
        try
        {
            var dir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "ControlMe");
            Directory.CreateDirectory(dir);
            var path = Path.Combine(dir, $"diagnostics-{DateTime.Now:yyyyMMdd-HHmmss}.txt");

            var sb = new System.Text.StringBuilder();
            sb.AppendLine("Mahameho — Windows agent diagnostic report");
            sb.AppendLine($"Generated:          {DateTimeOffset.Now:yyyy-MM-dd HH:mm:ss zzz}");
            sb.AppendLine($"Machine:            {Environment.MachineName}");
            sb.AppendLine($"Agent version:      {SupabaseClient.AgentVersion}");
            sb.AppendLine($"Backend host:       {_supabase.BackendHost}");
            sb.AppendLine($"Token saved:        {DeviceTokenStore.HasToken}");
            sb.AppendLine($"Configured:         {_supabase.IsConfigured}");
            sb.AppendLine($"Status:             {_service.Status}");
            sb.AppendLine($"Last heartbeat OK:  {_service.LastHeartbeatOkAt?.ToString("yyyy-MM-dd HH:mm:ss") ?? "never"}");
            sb.AppendLine($"Last healthy sync:  {_service.LastSyncOkAt?.ToString("yyyy-MM-dd HH:mm:ss") ?? "never"}");
            sb.AppendLine($"Pending commands:   {(_service.LastPendingCommandCount < 0 ? "no successful poll yet" : _service.LastPendingCommandCount.ToString())}");
            sb.AppendLine();
            sb.AppendLine("Recent agent log (sanitized — the agent never logs tokens or secrets):");
            foreach (var item in LogList.Items) sb.AppendLine("  " + item);
            File.WriteAllText(path, sb.ToString());

            DiagResultBox.Visibility = Visibility.Visible;
            DiagTestResult.Text = "✓ اتصدّر تقرير التشخيص (من غير أي توكن أو أسرار): " + path;
            try
            {
                System.Diagnostics.Process.Start(
                    new System.Diagnostics.ProcessStartInfo(path) { UseShellExecute = true });
            }
            catch { /* opening is best-effort; the file is written either way */ }
        }
        catch (Exception ex)
        {
            DiagResultBox.Visibility = Visibility.Visible;
            DiagTestResult.Text = "✗ مقدرناش نصدّر التقرير: " + ex.Message;
        }
    }

    // =====================================================================
    // Tray
    // =====================================================================

    private void SetupTray()
    {
        _tray = new System.Windows.Forms.NotifyIcon
        {
            Icon = (Environment.ProcessPath is { } exe ? System.Drawing.Icon.ExtractAssociatedIcon(exe) : null)
                   ?? System.Drawing.SystemIcons.Shield,
            Text = "محاميحو للإنتاجية",
            Visible = true,
        };
        var menu = new System.Windows.Forms.ContextMenuStrip();
        menu.Items.Add("فتح محاميحو للإنتاجية", null, (_, _) => { Show(); WindowState = WindowState.Normal; Activate(); });
        menu.Items.Add("مزامنة دلوقتي", null, async (_, _) => await _service.SyncOnceAsync());
        menu.Items.Add("إنهاء", null, (_, _) => { _reallyClose = true; Close(); });
        _tray.ContextMenuStrip = menu;
        _tray.DoubleClick += (_, _) => { Show(); WindowState = WindowState.Normal; Activate(); };
    }

    protected override void OnClosing(System.ComponentModel.CancelEventArgs e)
    {
        if (!_reallyClose)
        {
            e.Cancel = true;
            Hide();
            _tray?.ShowBalloonTip(2000, "محاميحو للإنتاجية", "الوكيل شغّال في الخلفية. دوسي على الأيقونة عشان تفتحيه.", System.Windows.Forms.ToolTipIcon.Info);
            return;
        }
        _tray?.Dispose();
        base.OnClosing(e);
    }

    // =====================================================================
    // Custom title bar (WindowStyle=None + WindowChrome). The window buttons
    // live on the right and the logo/name on the left. Close still hides to
    // the tray (same as before), so the agent keeps running.
    // =====================================================================

    private void Min_Click(object sender, RoutedEventArgs e) => WindowState = WindowState.Minimized;

    private void MaxRestore_Click(object sender, RoutedEventArgs e) =>
        WindowState = WindowState == WindowState.Maximized ? WindowState.Normal : WindowState.Maximized;

    private void TitleClose_Click(object sender, RoutedEventArgs e) => Close();

    protected override void OnStateChanged(EventArgs e)
    {
        base.OnStateChanged(e);
        if (MaxBtn is not null)
        {
            MaxBtn.Content = WindowState == WindowState.Maximized ? "\uE923" : "\uE922";
            MaxBtn.ToolTip = WindowState == WindowState.Maximized ? "استعادة" : "تكبير";
        }
    }

    // Without the OS frame, a maximized borderless window would cover the
    // taskbar. Constrain the maximized size to the monitor work area.
    protected override void OnSourceInitialized(EventArgs e)
    {
        base.OnSourceInitialized(e);
        var handle = new System.Windows.Interop.WindowInteropHelper(this).Handle;
        System.Windows.Interop.HwndSource.FromHwnd(handle)?.AddHook(WindowProc);
    }

    private static IntPtr WindowProc(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        if (msg == 0x0024) // WM_GETMINMAXINFO
        {
            WmGetMinMaxInfo(hwnd, lParam);
            handled = true;
        }
        return IntPtr.Zero;
    }

    private static void WmGetMinMaxInfo(IntPtr hwnd, IntPtr lParam)
    {
        var mmi = Marshal.PtrToStructure<MINMAXINFO>(lParam);
        const int MONITOR_DEFAULTTONEAREST = 0x00000002;
        var monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        if (monitor != IntPtr.Zero)
        {
            var info = new MONITORINFO { cbSize = Marshal.SizeOf<MONITORINFO>() };
            if (GetMonitorInfo(monitor, ref info))
            {
                var work = info.rcWork;
                var mon = info.rcMonitor;
                mmi.ptMaxPosition.X = Math.Abs(work.left - mon.left);
                mmi.ptMaxPosition.Y = Math.Abs(work.top - mon.top);
                mmi.ptMaxSize.X = Math.Abs(work.right - work.left);
                mmi.ptMaxSize.Y = Math.Abs(work.bottom - work.top);
            }
        }
        Marshal.StructureToPtr(mmi, lParam, true);
    }

    [DllImport("user32.dll")] private static extern IntPtr MonitorFromWindow(IntPtr handle, int flags);
    [DllImport("user32.dll")] private static extern bool GetMonitorInfo(IntPtr hMonitor, ref MONITORINFO lpmi);

    [StructLayout(LayoutKind.Sequential)]
    private struct POINTSTRUCT { public int X; public int Y; }
    [StructLayout(LayoutKind.Sequential)]
    private struct RECTSTRUCT { public int left; public int top; public int right; public int bottom; }
    [StructLayout(LayoutKind.Sequential)]
    private struct MINMAXINFO
    {
        public POINTSTRUCT ptReserved;
        public POINTSTRUCT ptMaxSize;
        public POINTSTRUCT ptMaxPosition;
        public POINTSTRUCT ptMinTrackSize;
        public POINTSTRUCT ptMaxTrackSize;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct MONITORINFO
    {
        public int cbSize;
        public RECTSTRUCT rcMonitor;
        public RECTSTRUCT rcWork;
        public int dwFlags;
    }

    // =====================================================================
    // Pairing
    // =====================================================================

    private void RefreshLinkPanels()
    {
        var linked = DeviceTokenStore.HasToken;
        LinkRoot.Visibility = linked ? Visibility.Collapsed : Visibility.Visible;
        ShellRoot.Visibility = linked ? Visibility.Visible : Visibility.Collapsed;
    }

    private async Task StartPairingAsync()
    {
        _pairCts?.Cancel();
        _pairCts = new CancellationTokenSource();
        var ct = _pairCts.Token;
        ApprovePanel.Visibility = Visibility.Collapsed;
        PairCodeText.Text = "— — —";
        PairQrImage.Source = null;
        PairHintText.Text = "جارٍ طلب كود…";

        var started = await _supabase.PairStartAsync(ct);
        if (started is null)
        {
            PairHintText.Text = "مش قادر أوصل للخادم. اتأكدي إن النت شغّال ودوسي «كود جديد».";
            return;
        }
        _pair = started;
        PairCodeText.Text = started.Code[..3] + " " + started.Code[3..];
        PairQrImage.Source = QrImage($"{{\"code\":\"{started.Code}\"}}");
        PairHintText.Text = "اكتبي الكود ده في اللوحة. بيتجدد لوحده كل ١٠ دقايق.";
        var renewAt = (DateTimeOffset.TryParse(started.ExpiresAt, out var exp)
            ? exp : DateTimeOffset.UtcNow.AddMinutes(10)).AddSeconds(-30);

        while (!ct.IsCancellationRequested)
        {
            await Task.Delay(3000, ct).ContinueWith(_ => { });
            if (ct.IsCancellationRequested) return;
            if (ApprovePanel.Visibility != Visibility.Visible && DateTimeOffset.UtcNow >= renewAt)
            {
                _ = StartPairingAsync();
                return;
            }
            var st = await _supabase.PairStatusAsync(started.PairingId, started.PairSecret, ct);
            if (st is null) continue;
            switch (st.Status)
            {
                case "claimed":
                    ApproveText.Text =
                        $"الحساب {st.ControllerEmail ?? ""} عايز يربط الجهاز ده" +
                        (st.DeviceName is not null ? $" باسم «{st.DeviceName}»" : "") +
                        ". لو وافقتي، الحساب ده هيقدر يبعت أوامر للجهاز (قفل تطبيقات، قفل الشاشة…). تقدري تفصلي الربط في أي وقت من الإعدادات.";
                    ApprovePanel.Visibility = Visibility.Visible;
                    PairHintText.Text = "وصل طلب ربط — راجعي ووافقي أو ارفضي.";
                    break;
                case "approved":
                    if (st.Token is not null)
                    {
                        DeviceTokenStore.Save(st.Token);
                        _logger.Info("Device paired via code; token delivered by server.");
                        RefreshLinkPanels();
                        await RefreshAppsAsync();
                        ShowPage("home");
                        NavHome.IsChecked = true;
                        return;
                    }
                    break;
                case "expired":
                    _ = StartPairingAsync();
                    return;
                case "rejected":
                    PairHintText.Text = "اترفض الطلب. دوسي «كود جديد» لو عايزة تربطي تاني.";
                    return;
            }
        }
    }

    private async void Approve_Click(object sender, RoutedEventArgs e)
    {
        if (_pair is null) return;
        var ok = await _supabase.PairApproveAsync(_pair.PairingId, _pair.PairSecret);
        PairHintText.Text = ok
            ? "وافقتي — جارٍ إكمال الربط…"
            : "الموافقة موصلتش. اتأكدي من النت وحاولي تاني.";
    }

    private async void Reject_Click(object sender, RoutedEventArgs e)
    {
        if (_pair is null) return;
        await _supabase.PairRejectAsync(_pair.PairingId, _pair.PairSecret);
        _logger.Info("Pairing request rejected by user.");
        await StartPairingAsync();
    }

    private async void NewCode_Click(object sender, RoutedEventArgs e) => await StartPairingAsync();

    private static BitmapImage? QrImage(string content)
    {
        try
        {
            using var gen = new QRCodeGenerator();
            using var data = gen.CreateQrCode(content, QRCodeGenerator.ECCLevel.M);
            var png = new PngByteQRCode(data).GetGraphic(8);
            var img = new BitmapImage();
            using var ms = new MemoryStream(png);
            img.BeginInit();
            img.CacheOption = BitmapCacheOption.OnLoad;
            img.StreamSource = ms;
            img.EndInit();
            img.Freeze();
            return img;
        }
        catch { return null; }
    }

    // =====================================================================
    // Status / command log
    // =====================================================================

    private void SetStatus(AgentStatus status)
    {
        var connected = status == AgentStatus.Connected;
        ConnTitle.Text = connected ? "كل حاجة شغّالة"
            : status == AgentStatus.AuthRejected ? "الربط اترفض من الخادم"
            : status == AgentStatus.Error ? "فيه مشكلة في الاتصال" : "مش متصل";
        ConnTitle.Foreground = connected ? Brush("SuccessBrush") : Brush("DangerBrush");
        ConnSub.Text = connected
            ? "الجهاز مربوط باللوحة والأوامر بتوصل تلقائيًا. قفل النافذة بيخفيها في شريط المهام والوكيل يفضل شغّال."
            : status == AgentStatus.AuthRejected
                ? "التوكن المحفوظ على الجهاز ده الخادم مش عارفه (اتلغى، أو اتعمل على مشروع تاني). روحي الإعدادات ← «فكّ الربط»، وبعدين اربطي الجهاز من جديد. بنهدّي المحاولات تلقائيًا لحد ما تعيدي الربط."
                : "اتأكدي إن النت شغّال. بنحاول تاني لوحدنا كل شوية.";

        ShareBanner.Visibility = _service.IsScreenSharing ? Visibility.Visible : Visibility.Collapsed;
        RefreshPermsUI();
        RefreshLinkPanels();
    }

    private void AddCmdLog(string type, bool ok)
    {
        var label = type switch
        {
            "Ping" => "اختبار اتصال",
            "LockDevice" => "قفل الشاشة",
            "UnlockDevice" => "فتح الشاشة",
            "LockApp" => "قفل تطبيق",
            "UnlockApp" => "فتح تطبيق",
            "BlockApp" => "حظر تطبيق",
            "AllowApp" => "إلغاء حظر",
            "TempLock" => "قفل مؤقت",
            "GetInstalledApps" => "قائمة البرامج",
            "TakeScreenshot" => "لقطة شاشة",
            "StartScreenShare" => "مشاركة الشاشة",
            "StopScreenShare" => "إيقاف المشاركة",
            "RemoteInput" => "تحكّم عن بُعد",
            "GetUsage" => "إحصائيات الاستخدام",
            _ => type,
        };
        CmdEmpty.Visibility = Visibility.Collapsed;
        CmdLogList.Items.Insert(0, CmdRow(label, ok, DateTime.Now));
        if (CmdLogList.Items.Count > 200) CmdLogList.Items.RemoveAt(CmdLogList.Items.Count - 1);
        LastCmdText.Text = $"آخر أمر: {label} — {(ok ? "اتنفّذ ✓" : "فشل")} ({DateTime.Now:HH:mm})";
    }

    private Border CmdRow(string label, bool ok, DateTime when)
    {
        var card = new Border
        {
            Background = Brush("SurfaceMutedBrush"),
            CornerRadius = new CornerRadius(10),
            Padding = new Thickness(12, 9, 12, 9),
            Margin = new Thickness(0, 0, 0, 6),
        };
        var grid = new Grid();
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        var badge = new Border
        {
            Background = ok ? Brush("SuccessSoftBrush") : Brush("DangerSoftBrush"),
            CornerRadius = new CornerRadius(8), Padding = new Thickness(8, 3, 8, 3),
            VerticalAlignment = VerticalAlignment.Center,
        };
        badge.Child = new TextBlock
        {
            Text = ok ? "تم" : "فشل", FontSize = 11, FontWeight = FontWeights.SemiBold,
            Foreground = ok ? Brush("SuccessBrush") : Brush("DangerBrush"),
        };
        Grid.SetColumn(badge, 0);
        grid.Children.Add(badge);
        var name = new TextBlock { Text = label, Foreground = Brush("TextBrush"), Margin = new Thickness(10, 0, 0, 0), VerticalAlignment = VerticalAlignment.Center };
        Grid.SetColumn(name, 1);
        grid.Children.Add(name);
        var time = new TextBlock { Text = when.ToString("HH:mm"), Foreground = Brush("MutedBrush"), FontSize = 11.5, VerticalAlignment = VerticalAlignment.Center, FlowDirection = FlowDirection.LeftToRight };
        Grid.SetColumn(time, 2);
        grid.Children.Add(time);
        card.Child = grid;
        return card;
    }

    // =====================================================================
    // Applications
    // =====================================================================

    private async Task RefreshAppsAsync()
    {
        var apps = await Task.Run(CommandExecutor.GetInstalledApps);
        var today = _service.Usage.TodayKey();
        _appsAll.Clear();
        foreach (var a in apps.OrderBy(a => a.DisplayName))
        {
            var exe = !string.IsNullOrEmpty(a.ExecutablePath)
                ? Path.GetFileName(a.ExecutablePath!) : null;
            var blocked = exe is not null && _service.IsAppBlocked(exe);
            var secs = exe is not null ? _service.Usage.SecondsForApp(today, exe.ToLowerInvariant()) : 0;
            var usage = secs > 0 ? $"{FmtDur(secs)} النهارده" : "مش متتبّع النهارده";
            _appsAll.Add(new InstalledAppView(a.DisplayName, blocked ? "محظور" : "مسموح", usage, blocked));
        }
        RebuildAppsView();
    }

    private void RebuildAppsView()
    {
        var q = (AppsSearch.Text ?? "").Trim();
        _appsView.Clear();
        foreach (var v in _appsAll)
            if (q.Length == 0 || v.DisplayName.Contains(q, StringComparison.OrdinalIgnoreCase))
                _appsView.Add(v);
        AppsCountText.Text = q.Length == 0
            ? $"{_appsAll.Count} برنامج مثبت"
            : $"{_appsView.Count} من {_appsAll.Count} برنامج";
        AppsEmpty.Visibility = _appsView.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
    }

    private void AppsSearch_Changed(object sender, TextChangedEventArgs e)
    {
        if (!_navReady) return;
        RebuildAppsView();
    }

    // =====================================================================
    // Settings / permissions handlers
    // =====================================================================

    private void SaveToken_Click(object sender, RoutedEventArgs e)
    {
        var token = TokenBox.Password.Trim();
        if (!token.StartsWith("cm_live_"))
        {
            MessageBox.Show("التوكن مش صح — لازم يبدأ بـ cm_live_.", "محاميحو للإنتاجية");
            return;
        }
        DeviceTokenStore.Save(token);
        TokenBox.Clear();
        _pairCts?.Cancel();
        RefreshLinkPanels();
        _ = RefreshAppsAsync();
        ShowPage("home");
        NavHome.IsChecked = true;
        _logger.Info("Device token saved (advanced paste).");
    }

    private async Task CheckForUpdateAsync()
    {
        try
        {
            using var http = new System.Net.Http.HttpClient { Timeout = TimeSpan.FromSeconds(8) };
            http.DefaultRequestHeaders.UserAgent.ParseAdd("ControlMe-Agent");
            var json = await http.GetStringAsync(
                "https://api.github.com/repos/fatmakhaled5445-glitch/controlme/releases/latest");
            using var doc = System.Text.Json.JsonDocument.Parse(json);
            var tag = doc.RootElement.GetProperty("tag_name").GetString()?.TrimStart('v') ?? "";
            var current = System.Reflection.Assembly.GetExecutingAssembly().GetName().Version;
            if (tag.Length > 0 && Version.TryParse(tag, out var latest) &&
                current is not null && latest > current)
            {
                UpdateText.Text = $"فيه تحديث جديد: إصدار {tag}";
                UpdatePanel.Visibility = Visibility.Visible;
            }
        }
        catch { /* offline or releases not public yet — stay quiet */ }
    }

    private void Update_Click(object sender, RoutedEventArgs e) =>
        System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(
            "https://github.com/fatmakhaled5445-glitch/controlme/releases/latest/download/controlme-setup.exe")
        { UseShellExecute = true });

    private async void RefreshApps_Click(object sender, RoutedEventArgs e) => await RefreshAppsAsync();
    private async void SyncNow_Click(object sender, RoutedEventArgs e) => await _service.SyncOnceAsync();

    private void Theme_Click(object sender, RoutedEventArgs e)
    {
        if (sender is FrameworkElement fe && fe.Tag is string key)
        {
            App.ApplyTheme(key);
            UpdateThemeToggleGlyph();
            RepaintDynamic();
        }
    }

    private void ToggleTheme_Click(object sender, RoutedEventArgs e)
    {
        App.ApplyTheme(App.CurrentTheme == "Dark" ? "Light" : "Dark");
        UpdateThemeToggleGlyph();
        RepaintDynamic();
    }

    private void UpdateThemeToggleGlyph()
        // moon when light (switch to dark), sun when dark (switch to light)
        => ThemeToggleGlyph.Text = App.CurrentTheme == "Dark" ? "\uE706" : "\uE708";

    /// <summary>Repaint code-built visuals so a theme switch recolors them.</summary>
    private void RepaintDynamic()
    {
        RenderLive();
        if (DeviceTokenStore.HasToken) RebuildAppsView();
    }

    private bool _togglesLoading;

    private void ScreenShareToggle_Changed(object sender, RoutedEventArgs e)
    {
        if (_togglesLoading) return;
        var on = ScreenShareToggle.IsChecked == true;
        _service.SetScreenShareConsent(on);
        _config.ScreenShareEnabled = on;
        _logger.Info(on
            ? "مشاركة الشاشة: مسموح بيها — بتتسأل موافقة في كل جلسة."
            : "مشاركة الشاشة: متوقفة.");
        RefreshPermsUI();
    }

    private void RemoteInputToggle_Changed(object sender, RoutedEventArgs e)
    {
        if (_togglesLoading) return;
        var on = RemoteInputToggle.IsChecked == true;
        _service.SetRemoteInputConsent(on);
        _config.RemoteInputEnabled = on;
        _logger.Info(on
            ? "التحكم بالماوس والكيبورد: مسموح بيه للجلسة."
            : "التحكم بالماوس والكيبورد: متوقف.");
        RefreshPermsUI();
    }

    private void RevokeNow_Click(object sender, RoutedEventArgs e)
    {
        ScreenShareToggle.IsChecked = false; // triggers ScreenShareToggle_Changed → stops the session
        RemoteInputToggle.IsChecked = false;
        _logger.Info("أوقفت مشاركة الشاشة والتحكم فورًا من زر الإيقاف.");
    }

    private void OpenLogs_Click(object sender, RoutedEventArgs e)
    {
        try
        {
            var dir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "ControlMe");
            Directory.CreateDirectory(dir);
            System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("explorer.exe", $"\"{dir}\"") { UseShellExecute = true });
        }
        catch (Exception ex) { _logger.Warn($"Could not open logs folder: {ex.Message}"); }
    }

    private const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private static bool IsStartupEnabled()
    {
        using var key = Registry.CurrentUser.OpenSubKey(RunKey);
        return key?.GetValue("ControlMeAgent") is not null;
    }

    private void StartupToggle_Changed(object sender, RoutedEventArgs e)
    {
        if (_togglesLoading) return;
        using var key = Registry.CurrentUser.OpenSubKey(RunKey, writable: true);
        if (key is null) return;
        if (StartupToggle.IsChecked == true)
            key.SetValue("ControlMeAgent", $"\"{Environment.ProcessPath}\"");
        else
            key.DeleteValue("ControlMeAgent", throwOnMissingValue: false);
    }

    private async void Unlink_Click(object sender, RoutedEventArgs e)
    {
        if (MessageBox.Show("فصل الجهاز عن محاميحو للإنتاجية؟ التحكم عن بُعد هيقف فورًا.",
                "فصل الجهاز", MessageBoxButton.YesNo, MessageBoxImage.Warning) != MessageBoxResult.Yes)
            return;
        _service.Unlink();
        RefreshLinkPanels();
        _logger.Info("Device unlinked by user.");
        await StartPairingAsync();
    }

    private sealed record InstalledAppView(string DisplayName, string Status, string UsageText, bool Blocked);
}
