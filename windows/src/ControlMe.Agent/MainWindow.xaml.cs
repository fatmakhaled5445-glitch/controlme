using System;
using System.Collections.ObjectModel;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using ControlMe.Agent.Core;
using ControlMe.Agent.Services;
using Microsoft.Win32;
using QRCoder;

namespace ControlMe.Agent;

/// <summary>
/// Status window for the managed device (Arabic, RTL, tabs).
/// Pairing: shows a 6-digit code + QR; linking completes only after the
/// device owner clicks "موافقة" here, and the server then delivers the
/// device token once (never typed by hand; a paste fallback stays under
/// "متقدم"). Closing the window minimises to the tray — the agent keeps
/// running and its tray icon stays visible.
/// </summary>
public partial class MainWindow : Window
{
    private readonly AgentService _service;
    private readonly SupabaseClient _supabase;
    private readonly AgentConfig _config;
    private readonly AgentLogger _logger;
    private readonly ObservableCollection<InstalledAppView> _apps = new();
    private System.Windows.Forms.NotifyIcon? _tray;
    private bool _reallyClose;

    private SupabaseClient.PairStartResult? _pair;
    private CancellationTokenSource? _pairCts;

    public MainWindow(AgentService service, SupabaseClient supabase, AgentConfig config, AgentLogger logger)
    {
        InitializeComponent();
        _service = service;
        _supabase = supabase;
        _config = config;
        _logger = logger;

        AppsList.ItemsSource = _apps;
        _togglesLoading = true;
        ScreenShareToggle.IsChecked = _config.ScreenShareEnabled;
        RemoteInputToggle.IsChecked = _config.RemoteInputEnabled;
        StartupToggle.IsChecked = IsStartupEnabled();
        _togglesLoading = false;
        // Reflect the saved consent into the running service, so a checkbox
        // that shows "on" is actually "on" in the executor too.
        _service.SetScreenShareConsent(ScreenShareToggle.IsChecked == true);
        _service.SetRemoteInputConsent(RemoteInputToggle.IsChecked == true);
        VersionText.Text = "v" + (System.Reflection.Assembly.GetExecutingAssembly()
                                    .GetName().Version?.ToString() ?? "?");

        _logger.LineLogged += line => Dispatcher.Invoke(() =>
        {
            LogList.Items.Add(line);
            if (LogList.Items.Count > 300) LogList.Items.RemoveAt(0);
            LogList.ScrollIntoView(LogList.Items[^1]);
        });
        _service.StatusChanged += s => Dispatcher.Invoke(() => SetStatus(s));
        _service.CommandExecuted += (type, ok) => Dispatcher.Invoke(() => AddCmdLog(type, ok));

        SetupTray();
        RefreshLinkPanels();
        Loaded += async (_, _) =>
        {
            if (DeviceTokenStore.HasToken) await RefreshAppsAsync();
            else await StartPairingAsync();
            await CheckForUpdateAsync();
            RenderUsage();
        };

        // Keep the home "today" and usage tab fresh, like the dashboard.
        _uiTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(5) };
        _uiTimer.Tick += (_, _) => RenderUsage();
        _uiTimer.Start();
    }

    private readonly DispatcherTimer _uiTimer;

    private void GotoUsage_Click(object sender, RoutedEventArgs e) => Tabs.SelectedIndex = 1;

    private static string FmtDur(long sec)
    {
        if (sec < 60) return $"{sec} ث";
        var h = sec / 3600; var m = (sec % 3600) / 60;
        if (h > 0) return m > 0 ? $"{h} س {m} د" : $"{h} س";
        return $"{m} د";
    }

    /// <summary>Paint the home "today" card and the usage tab from the
    /// local usage tracker (the same numbers uploaded to the dashboard).</summary>
    private void RenderUsage()
    {
        if (!DeviceTokenStore.HasToken) return;
        var u = _service.Usage;
        var today = u.TodayKey();
        var total = u.TotalSeconds(today);

        HomeTotalText.Text = FmtDur(total);
        HomeTopPanel.Children.Clear();
        foreach (var (key, label, seconds) in u.TopApps(today, 3))
            HomeTopPanel.Children.Add(AppLine(label, seconds));

        // Usage tab
        UsageTotalText.Text = FmtDur(total);
        var week = u.LastDays(7);
        var weekMax = Math.Max(1, week.Max(d => d.Seconds));
        UsageWeekPanel.Children.Clear();
        string[] wd = { "أحد", "اتنين", "تلات", "أربع", "خميس", "جمعة", "سبت" };
        foreach (var (day, seconds) in week)
        {
            var dow = DateTime.TryParse(day, out var dt) ? wd[(int)dt.DayOfWeek] : "";
            UsageWeekPanel.Children.Add(WeekBar(dow, seconds, weekMax, day == today));
        }

        UsageTopPanel.Children.Clear();
        var top = u.TopApps(today, 8);
        var topMax = top.Count > 0 ? Math.Max(1, top.Max(a => a.Seconds)) : 1;
        foreach (var (key, label, seconds) in top)
            UsageTopPanel.Children.Add(AppBarRow(label, seconds, topMax));

        var anyData = total > 0 || week.Any(d => d.Seconds > 0);
        UsageEmpty.Visibility = anyData ? Visibility.Collapsed : Visibility.Visible;
    }

    private static StackPanel AppLine(string label, long seconds)
    {
        var row = new DockPanel { Margin = new Thickness(0, 3, 0, 3) };
        var dur = new TextBlock { Text = FmtDur(seconds), Foreground = Brush("MutedBrush") };
        DockPanel.SetDock(dur, Dock.Left);
        row.Children.Add(dur);
        row.Children.Add(new TextBlock { Text = label, TextTrimming = TextTrimming.CharacterEllipsis });
        var holder = new StackPanel();
        holder.Children.Add(row);
        return holder;
    }

    private static Grid WeekBar(string label, long seconds, long max, bool highlight)
    {
        var g = new Grid { Width = 40, Margin = new Thickness(3, 0, 3, 0) };
        g.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
        g.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        var barArea = new Grid { Height = 92, VerticalAlignment = VerticalAlignment.Bottom };
        var bar = new Border
        {
            Width = 22,
            Height = Math.Max(4, (double)seconds / max * 88),
            VerticalAlignment = VerticalAlignment.Bottom,
            CornerRadius = new CornerRadius(5),
            Background = highlight ? Brush("AccentBrush") : Brush("SurfaceMutedBrush"),
            ToolTip = FmtDur(seconds),
        };
        barArea.Children.Add(bar);
        Grid.SetRow(barArea, 0);
        g.Children.Add(barArea);
        var lbl = new TextBlock
        {
            Text = label, FontSize = 11, Foreground = Brush("MutedBrush"),
            HorizontalAlignment = HorizontalAlignment.Center, Margin = new Thickness(0, 4, 0, 0),
        };
        Grid.SetRow(lbl, 1);
        g.Children.Add(lbl);
        return g;
    }

    private static StackPanel AppBarRow(string label, long seconds, long max)
    {
        var holder = new StackPanel { Margin = new Thickness(0, 5, 0, 5) };
        var head = new DockPanel();
        var dur = new TextBlock { Text = FmtDur(seconds), Foreground = Brush("MutedBrush"), FontWeight = FontWeights.SemiBold };
        DockPanel.SetDock(dur, Dock.Left);
        head.Children.Add(dur);
        head.Children.Add(new TextBlock { Text = label, TextTrimming = TextTrimming.CharacterEllipsis });
        holder.Children.Add(head);
        // A proportional bar: two star-weighted columns (filled / rest).
        var ratioGrid = new Grid { Margin = new Thickness(0, 4, 0, 0) };
        ratioGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(seconds, GridUnitType.Star) });
        ratioGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(Math.Max(0, max - seconds), GridUnitType.Star) });
        var filled = new Border { Height = 7, CornerRadius = new CornerRadius(4), Background = Brush("AccentBrush") };
        Grid.SetColumn(filled, 0);
        var rest = new Border { Height = 7, CornerRadius = new CornerRadius(4), Background = Brush("SurfaceMutedBrush") };
        Grid.SetColumn(rest, 1);
        ratioGrid.Children.Add(rest);
        ratioGrid.Children.Add(filled);
        holder.Children.Add(ratioGrid);
        return holder;
    }

    private static SolidColorBrush Brush(string key)
        => (SolidColorBrush)Application.Current.Resources[key];

    // -----------------------------------------------------------------
    // Tray: closing minimises; the icon (and the agent) stay visible.
    // -----------------------------------------------------------------

    private void SetupTray()
    {
        _tray = new System.Windows.Forms.NotifyIcon
        {
            // The exe carries Resources\app.ico (the ControlMe avatar); fall
            // back to the stock shield if it cannot be read.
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
            _tray?.ShowBalloonTip(2000, "محاميحو للإنتاجية", "الوكيل شغال في الخلفية. دوس على الأيقونة عشان تفتحه.", System.Windows.Forms.ToolTipIcon.Info);
            return;
        }
        _tray?.Dispose();
        base.OnClosing(e);
    }

    // -----------------------------------------------------------------
    // Pairing
    // -----------------------------------------------------------------

    private void RefreshLinkPanels()
    {
        var linked = DeviceTokenStore.HasToken;
        PairPanel.Visibility = linked ? Visibility.Collapsed : Visibility.Visible;
        LinkedPanel.Visibility = linked ? Visibility.Visible : Visibility.Collapsed;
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
            PairHintText.Text = "مش قادر أوصل للخادم. تأكد إن النت شغال ودوس «كود جديد».";
            return;
        }
        _pair = started;
        PairCodeText.Text = started.Code[..3] + " " + started.Code[3..];
        PairQrImage.Source = QrImage($"{{\"code\":\"{started.Code}\"}}");
        PairHintText.Text = "اكتب الكود ده في اللوحة. بيتجدد لوحده كل ١٠ دقايق.";
        // The server forgets a code after 10 minutes; renew it a little early
        // so the code on screen is always one the dashboard accepts.
        var renewAt = (DateTimeOffset.TryParse(started.ExpiresAt, out var exp)
            ? exp : DateTimeOffset.UtcNow.AddMinutes(10)).AddSeconds(-30);

        while (!ct.IsCancellationRequested)
        {
            await Task.Delay(3000, ct).ContinueWith(_ => { });
            if (ct.IsCancellationRequested) return;
            if (ApprovePanel.Visibility != Visibility.Visible && DateTimeOffset.UtcNow >= renewAt)
            {
                _ = StartPairingAsync();   // starts a fresh loop; this one ends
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
                        ". لو وافقت، الحساب ده هيقدر يبعت أوامر للجهاز (قفل تطبيقات، قفل الشاشة…). تقدر تفصل الربط في أي وقت من الإعدادات.";
                    ApprovePanel.Visibility = Visibility.Visible;
                    PairHintText.Text = "وصل طلب ربط — راجع ووافق أو ارفض.";
                    break;
                case "approved":
                    if (st.Token is not null)
                    {
                        DeviceTokenStore.Save(st.Token);
                        _logger.Info("Device paired via code; token delivered by server.");
                        RefreshLinkPanels();
                        await RefreshAppsAsync();
                        return;
                    }
                    break;
                case "expired":
                    // Nobody used the code in time: show a fresh one.
                    _ = StartPairingAsync();
                    return;
                case "rejected":
                    PairHintText.Text = "اترفض الطلب. دوس «كود جديد» لو عايز تربط تاني.";
                    return;
            }
        }
    }

    private async void Approve_Click(object sender, RoutedEventArgs e)
    {
        if (_pair is null) return;
        var ok = await _supabase.PairApproveAsync(_pair.PairingId, _pair.PairSecret);
        PairHintText.Text = ok
            ? "وافقت — جارٍ إكمال الربط…"
            : "الموافقة موصلتش. تأكد من النت وحاول تاني.";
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

    // -----------------------------------------------------------------
    // Status / log / settings
    // -----------------------------------------------------------------

    private void SetStatus(AgentStatus status)
    {
        StatusText.Text = status switch
        {
            AgentStatus.Connected => "● متصل",
            AgentStatus.Offline => "● غير متصل",
            AgentStatus.Error => "● خطأ — شوف التفاصيل",
            _ => "● جارٍ البدء…",
        };
        StatusPill.Background = status == AgentStatus.Connected
            ? new System.Windows.Media.SolidColorBrush(System.Windows.Media.Color.FromRgb(0xDC, 0xFC, 0xE7))
            : new System.Windows.Media.SolidColorBrush(System.Windows.Media.Color.FromRgb(0xFE, 0xF3, 0xC7));
        LastSeenText.Text = $"آخر مزامنة: {DateTime.Now:HH:mm:ss}";

        var connected = status == AgentStatus.Connected;
        ConnTitle.Text = connected ? "كل حاجة شغالة" : status == AgentStatus.Error ? "فيه مشكلة في الاتصال" : "مش متصل";
        ConnTitle.Foreground = connected ? Brush("SuccessBrush") : Brush("WarnBrush");
        ConnSub.Text = connected
            ? "الجهاز مربوط باللوحة والأوامر بتوصل تلقائيًا. إغلاق النافذة بيخفيها في شريط المهام والوكيل يفضل شغال."
            : "اتأكد إن النت شغّال. بنحاول تاني لوحدنا كل شوية.";
        ShareBanner.Visibility = _service.IsScreenSharing ? Visibility.Visible : Visibility.Collapsed;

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
        var line = $"{label} — {(ok ? "اتنفذ ✓" : "فشل")} ({DateTime.Now:HH:mm})";
        CmdLogList.Items.Insert(0, line);
        LastCmdText.Text = "آخر أمر: " + line;
    }

    private async Task RefreshAppsAsync()
    {
        var apps = await Task.Run(CommandExecutor.GetInstalledApps);
        _apps.Clear();
        foreach (var a in apps.OrderBy(a => a.DisplayName))
            _apps.Add(new InstalledAppView(a));
        AppsCountText.Text = $"{_apps.Count} برنامج مثبت";
    }

    private void SaveToken_Click(object sender, RoutedEventArgs e)
    {
        var token = TokenBox.Password.Trim();
        if (!token.StartsWith("cm_live_"))
        {
            MessageBox.Show("التوكن مش صح — لازم يبدأ بـ cm_live_.", "ControlMe");
            return;
        }
        DeviceTokenStore.Save(token);
        TokenBox.Clear();
        _pairCts?.Cancel();
        RefreshLinkPanels();
        _logger.Info("Device token saved (advanced paste).");
    }

    /// Compare this build with the newest GitHub Release; show the
    /// update button only when a newer version really exists.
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
            RenderUsage(); // repaint code-built elements with the new brushes
        }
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
    }

    private const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private static bool IsStartupEnabled()
    {
        using var key = Registry.CurrentUser.OpenSubKey(RunKey);
        return key?.GetValue("ControlMeAgent") is not null;
    }

    private void StartupToggle_Changed(object sender, RoutedEventArgs e)
    {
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

    private sealed record InstalledAppView(InstalledApp App)
    {
        public string DisplayName => App.DisplayName;
        public string Status => App.IsBlocked ? "مقفول" : "مفتوح";
    }
}
