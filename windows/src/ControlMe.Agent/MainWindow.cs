using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Threading;
using ControlMe.Agent.Core;
using ControlMe.Agent.Services;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using Microsoft.Win32;

namespace ControlMe.Agent;

/// <summary>
/// The window. Everything on screen is /app-ui, the same files the phone
/// shows; this answers what the page asks for ({id, name, args} in, {id,
/// data} out) and tells it when an alarm rings.
/// </summary>
public sealed class MainWindow : Window
{
    private const string Origin = "https://mahameho.app.local/";
    private const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";

    private readonly AgentService _service;
    private readonly SupabaseClient _supabase;
    private readonly AppBlocker _blocker;
    private readonly AlarmClock _alarms;
    private readonly AgentConfig _config;
    private readonly AgentLogger _log;
    private readonly WebView2 _web = new();
    private readonly System.Windows.Forms.NotifyIcon _tray = new();
    private readonly Beeper _beeper = new();
    private SupabaseClient.PairStartResult? _pair;
    private bool _exit, _ready;

    // The alarm ringing now.
    private string? _ringing;
    private int _snoozes;
    private bool _test;
    private DateTime _rangAt;
    private (WindowState State, bool Visible) _before;

    public MainWindow(AgentService service, SupabaseClient supabase, AppBlocker blocker, AlarmClock alarms, AgentConfig config, AgentLogger log)
    {
        (_service, _supabase, _blocker, _alarms, _config, _log) = (service, supabase, blocker, alarms, config, log);
        Title = "محاميحو";
        Width = Math.Min(1180, SystemParameters.WorkArea.Width * .96); Height = Math.Min(780, SystemParameters.WorkArea.Height * .96); MinWidth = 380; MinHeight = 560;
        WindowStartupLocation = WindowStartupLocation.CenterScreen;
        Look();
        Content = _web;
        try { Icon = System.Windows.Media.Imaging.BitmapFrame.Create(new Uri("pack://application:,,,/Resources/app.ico")); } catch { }
        SourceInitialized += (_, _) =>
        {
            Look();
        };
        Activated += (_, _) => Event("resume", new { });
        Tray();
        _ = OpenPageAsync();

        var second = new DispatcherTimer { Interval = TimeSpan.FromSeconds(1) };
        second.Tick += (_, _) => Second();
        second.Start();
        _blocker.Closed += (_, label, at, limit) => Dispatcher.BeginInvoke(() => LockedNotice.Show(label, at, limit, BringUp));
    }

    // ---- window and tray -----------------------------------------------------

    public static bool Dark => LocalState.Get("look") != "light";

    /// <summary>Window frame and the colour behind the page: as chosen in the page.</summary>
    private void Look()
    {
        var c = Dark ? Color.FromRgb(0x14, 0x12, 0x30) : Color.FromRgb(0xF3, 0xF4, 0xFB);
        Background = new SolidColorBrush(c);
        try { _web.DefaultBackgroundColor = System.Drawing.Color.FromArgb(c.R, c.G, c.B); } catch { }
        var on = Dark ? 1 : 0; var h = new WindowInteropHelper(this).Handle;
        if (h != IntPtr.Zero) try { NativeMethods.DwmSetWindowAttribute(h, 20, ref on, sizeof(int)); } catch { }
    }

    public void StartHidden() => new WindowInteropHelper(this).EnsureHandle();

    public void BringUp()
    {
        Show();
        if (WindowState == WindowState.Minimized) WindowState = WindowState.Normal;
        Activate();
        NativeMethods.SetForegroundWindow(new WindowInteropHelper(this).Handle);
    }

    private void Tray()
    {
        _tray.Icon = (Environment.ProcessPath is { } exe ? System.Drawing.Icon.ExtractAssociatedIcon(exe) : null) ?? System.Drawing.SystemIcons.Application;
        _tray.Text = "محاميحو";
        _tray.Visible = true;
        _tray.DoubleClick += (_, _) => BringUp();
        var menu = new System.Windows.Forms.ContextMenuStrip { RightToLeft = System.Windows.Forms.RightToLeft.Yes };
        menu.Items.Add("افتح محاميحو", null, (_, _) => BringUp());
        menu.Items.Add("إنهاء", null, (_, _) => { if (_ringing is not null) return; _exit = true; _service.Usage.Dispose(); _tray.Dispose(); Application.Current.Shutdown(); });
        _tray.ContextMenuStrip = menu;
    }

    protected override void OnClosing(System.ComponentModel.CancelEventArgs e)
    {
        if (!_exit)
        {
            e.Cancel = true;
            if (_ringing is null)
            {
                Hide();
                if (LocalState.Get("told_tray") != "1")
                {
                    LocalState.Set("told_tray", "1");
                    _tray.ShowBalloonTip(3000, "محاميحو لسه شغال", "هتلاقيه جنب الساعة تحت.", System.Windows.Forms.ToolTipIcon.None);
                }
            }
        }
        base.OnClosing(e);
    }

    protected override void OnStateChanged(EventArgs e)
    {
        base.OnStateChanged(e);
        if (_ringing is not null && !_test && WindowState == WindowState.Minimized) WindowState = WindowState.Maximized;
    }

    // ---- the page --------------------------------------------------------------

    private async Task OpenPageAsync()
    {
        try
        {
            var ui = Path.Combine(AppFolder.Path, "ui");
            Unpack(ui);
            // The robot in tests/device drives the page; only with a pretend
            // server on this same computer, never in a real install.
            var test = Uri.TryCreate(_config.SupabaseUrl, UriKind.Absolute, out var s) && s.IsLoopback;
            var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(AppFolder.Path, "view"),
                test ? new CoreWebView2EnvironmentOptions("--remote-debugging-port=9222") : null);
            await _web.EnsureCoreWebView2Async(env);
            var core = _web.CoreWebView2;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.AreBrowserAcceleratorKeysEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsZoomControlEnabled = false;
            core.SetVirtualHostNameToFolderMapping("mahameho.app.local", ui, CoreWebView2HostResourceAccessKind.Deny);
            core.NavigationStarting += (_, e) => { if (!e.Uri.StartsWith(Origin, StringComparison.Ordinal)) e.Cancel = true; };
            core.NewWindowRequested += (_, e) => e.Handled = true;
            core.PermissionRequested += (_, e) => e.State = e.PermissionKind == CoreWebView2PermissionKind.Camera && e.Uri.StartsWith(Origin, StringComparison.Ordinal)
                ? CoreWebView2PermissionState.Allow : CoreWebView2PermissionState.Deny;
            core.WebMessageReceived += async (_, e) => { if (e.Source.StartsWith(Origin, StringComparison.Ordinal)) await AnswerAsync(e.TryGetWebMessageAsString()); };
            core.ProcessFailed += (_, _) => Dispatcher.BeginInvoke(() => { try { core.Reload(); } catch { } });
            core.Navigate(Origin + "index.html?v=" + typeof(MainWindow).Assembly.GetName().Version);
        }
        catch (Exception ex)
        {
            _log.Error($"The screens could not open: {ex}");
            var get = new Button { Content = "نزّله من مايكروسوفت", Padding = new Thickness(20, 10, 20, 10), HorizontalAlignment = HorizontalAlignment.Center, FontSize = 16 };
            get.Click += (_, _) => OpenLink("https://go.microsoft.com/fwlink/p/?LinkId=2124703");
            var box = new StackPanel { VerticalAlignment = VerticalAlignment.Center, FlowDirection = FlowDirection.RightToLeft };
            box.Children.Add(new TextBlock { Text = "محاميحو محتاج WebView2 عشان يفتح.\nنزّله، وبعدين افتح محاميحو تاني.", Foreground = Brushes.White, FontSize = 20, TextAlignment = TextAlignment.Center, Margin = new Thickness(24) });
            box.Children.Add(get);
            Content = box;
        }
    }

    /// <summary>The page is packed inside the exe; WebView2 reads it from disk.</summary>
    private static void Unpack(string folder)
    {
        var asm = typeof(MainWindow).Assembly;
        foreach (var name in asm.GetManifestResourceNames().Where(n => n.StartsWith("ui/")))
        {
            var file = Path.Combine(folder, name[3..].Replace('\\', '/').Replace('/', Path.DirectorySeparatorChar));
            Directory.CreateDirectory(Path.GetDirectoryName(file)!);
            using var from = asm.GetManifestResourceStream(name)!;
            using var to = File.Create(file);
            from.CopyTo(to);
        }
    }

    private void Send(object o) { try { _web.CoreWebView2?.PostWebMessageAsJson(JsonSerializer.Serialize(o)); } catch (Exception ex) { _log.Warn($"Page message lost: {ex.Message}"); } }
    private void Event(string name, object data) => Send(new { @event = name, data });

    private async Task AnswerAsync(string message)
    {
        using var doc = JsonDocument.Parse(message);
        var id = doc.RootElement.GetProperty("id").GetInt64();
        object? data = null;
        try { data = await HandleAsync(doc.RootElement.GetProperty("name").GetString()!, doc.RootElement.GetProperty("args")); }
        catch (Exception ex) { _log.Error($"{doc.RootElement.GetProperty("name")}: {ex.Message}"); }
        Send(new { id, data });
    }

    private static readonly object Ok = new { ok = true };
    private static string Str(JsonElement a, string n) => a.TryGetProperty(n, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString()! : "";
    private static bool Bool(JsonElement a, string n) => a.TryGetProperty(n, out var v) && v.ValueKind == JsonValueKind.True;
    private static JsonElement Json(string s) => JsonDocument.Parse(s).RootElement.Clone();

    private async Task<object?> HandleAsync(string name, JsonElement a)
    {
        switch (name)
        {
            case "info":
                _ready = true;
                return new
                {
                    platform = "windows", version = typeof(MainWindow).Assembly.GetName().Version!.ToString(3),
                    url = _config.SupabaseUrl.TrimEnd('/'), anon = _config.SupabaseAnonKey, session = AccountStore.Load(),
                    ring = _ringing is null ? null : (object)Ring(),
                };
            case "session.set": AccountStore.Save(Str(a, "session")); return Ok;
            case "status":
                return new
                {
                    linked = DeviceTokenStore.HasToken, rejected = _service.Status == AgentStatus.AuthRejected,
                    device_id = LocalState.Get("device_id"), perms = Array.Empty<object>(), startup = Startup(), fired = _alarms.Fired(),
                };
            case "usage":
            {
                var n = a.TryGetProperty("days", out var d) ? Math.Clamp(d.GetInt32(), 1, 7) : 7;
                return new
                {
                    days = Enumerable.Range(0, n).Select(i => DateTime.Now.Date.AddDays(-i).ToString("yyyy-MM-dd")).Select(day => (day, m: _service.Usage.MoreOf(day))).Select(x0 => new
                    {
                        day = x0.day, unlocks = x0.m.Unlocks, first_use = x0.m.First, last_use = x0.m.Last, hourly = x0.m.Hourly, opens = x0.m.Opens, blocked = x0.m.Blocked,
                        apps = _service.Usage.AppsOf(x0.day).Where(x => x.Seconds >= 10).Select(x => new { key = x.Key, label = x.Label, seconds = x.Seconds, opens = x.Opens }),
                    }),
                };
            }
            case "timeline": return _service.Usage.Timeline(a.TryGetProperty("days", out var td) ? Math.Clamp(td.GetInt32(), 1, 8) : 7);
            case "sites": return new { on = SiteLog.On, can = true, days = _service.Usage.Sites.Days(a.TryGetProperty("days", out var sd) ? sd.GetInt32() : 30) };
            case "sites.set": SiteLog.On = Bool(a, "on"); return Ok;
            case "sites.clear": _service.Usage.Sites.Clear(); return Ok;
            case "theme": LocalState.Set("look", Bool(a, "dark") ? "dark" : "light"); Look(); return Ok;
            case "icons":
            {
                var keys = a.GetProperty("keys").EnumerateArray().Select(k => k.GetString()!).ToList();
                return await Task.Run(() => keys.Select(k => (k, p: _service.Usage.PathOf(k))).Where(x => x.p is not null)
                    .Select(x => (x.k, png: WinAppIcons.PngFor(x.p!))).Where(x => x.png is not null).ToDictionary(x => x.k, x => x.png));
            }
            case "link.begin": return await LinkBeginAsync();
            case "link.finish": return await LinkFinishAsync();
            case "alarms.set": _alarms.FromApp(a.GetProperty("alarms").GetRawText(), Bool(a, "pending")); return Ok;
            case "alarm.fired.ack": _alarms.ForgetFired(a.GetProperty("ids").EnumerateArray().Select(x => x.GetString()!)); return Ok;
            case "alarm.test": StartRing(a.GetProperty("alarm").GetRawText(), 0, true); return Ok;
            case "alarm.stop": if (_ringing is { } r && !_test) { _alarms.Stopped(r); UsageTracker.AlarmStopped(); } EndRing(); return Ok;
            case "alarm.snooze": if (_ringing is { } s) _alarms.Snooze(s, _snoozes - 1, DateTime.Now); EndRing(); return Ok;
            case "startup.set":
            {
                using var key = Registry.CurrentUser.CreateSubKey(RunKey);
                if (Bool(a, "on")) key.SetValue("ControlMeAgent", $"\"{Environment.ProcessPath}\" --background");
                else key.DeleteValue("ControlMeAgent", false);
                return Ok;
            }
            case "dictate.start":
                // Windows' own voice typing (Win+H) writes into the open box.
                _web.Focus();
                NativeMethods.keybd_event(0x5B, 0, 0, UIntPtr.Zero); NativeMethods.keybd_event(0x48, 0, 0, UIntPtr.Zero);
                NativeMethods.keybd_event(0x48, 0, 2, UIntPtr.Zero); NativeMethods.keybd_event(0x5B, 0, 2, UIntPtr.Zero);
                return Ok;
            case "open": OpenLink(Str(a, "url")); return Ok;
            default: return null;
        }
    }

    private static bool Startup() { using var k = Registry.CurrentUser.OpenSubKey(RunKey); return k?.GetValue("ControlMeAgent") is not null; }
    private static void OpenLink(string url)
    {
        if (Uri.TryCreate(url, UriKind.Absolute, out var u) && u.Scheme == "https")
            try { System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(u.AbsoluteUri) { UseShellExecute = true }); } catch { }
    }

    // ---- linking: the signed-in page claims the code itself, so nobody types it ----

    private async Task<object> LinkBeginAsync()
    {
        // Another account must not be a way around someone's lock.
        if (DeviceTokenStore.HasToken && _service.Status != AgentStatus.AuthRejected && LocalState.PartnerActive()) return new { ok = false };
        string id;
        using (var root = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64))
        using (var k = root.OpenSubKey(@"SOFTWARE\Microsoft\Cryptography"))
            id = (k?.GetValue("MachineGuid") as string ?? Environment.MachineName) + "|" + Environment.UserName;
        var hw = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes("mahameho:" + id)))[..40].ToLowerInvariant();
        _pair = await _supabase.PairStartAsync(hw);
        var laptop = System.Windows.Forms.SystemInformation.PowerStatus.BatteryChargeStatus != System.Windows.Forms.BatteryChargeStatus.NoSystemBattery;
        return _pair is null ? new { ok = false } : new { ok = true, code = _pair.Code, name = laptop ? "اللابتوب" : "الكمبيوتر" };
    }

    private async Task<object> LinkFinishAsync()
    {
        if (_pair is not { } p) return new { ok = false };
        await _supabase.PairApproveAsync(p.PairingId, p.PairSecret);
        for (var i = 0; i < 8; i++)
        {
            var s = await _supabase.PairStatusAsync(p.PairingId, p.PairSecret);
            if (s?.Token is { } token) { _pair = null; _service.Relinked(token, s.DeviceId); return Ok; }
            await Task.Delay(1000);
        }
        return new { ok = false };
    }

    // ---- the alarm ------------------------------------------------------------------

    private object Ring() => new { alarm = Json(_ringing!), snoozes = _snoozes, test = _test };

    private void Second()
    {
        if (_alarms.Due(DateTime.Now) is { } due)
        {
            // Two in the same minute: one task is enough for both.
            if (_ringing is not null && !_test) _alarms.Stopped(due.Alarm); else StartRing(due.Alarm, due.Snoozes, false);
        }
        if (_ringing is null) return;
        if (DateTime.Now - _rangAt > TimeSpan.FromMinutes(30)) { if (!_test) _alarms.Stopped(_ringing); EndRing(); Event("ring.over", new { }); return; }
        // No screen to answer on (page failed): do not beep forever.
        if (!_ready && DateTime.Now - _rangAt > TimeSpan.FromMinutes(2)) { _alarms.Stopped(_ringing); EndRing(); return; }
        if (!_test && !IsActive) BringUp();
    }

    private void StartRing(string alarm, int snoozes, bool test)
    {
        if (_ringing is null) _before = (WindowState, IsVisible);
        (_ringing, _snoozes, _test, _rangAt) = (alarm, snoozes, test, DateTime.Now);
        BringUp();
        Topmost = true; WindowState = WindowState.Maximized;
        _beeper.Start();
        Event("ring", Ring());
    }

    private void EndRing()
    {
        _ringing = null; _beeper.Stop(); Topmost = false;
        WindowState = _before.State == WindowState.Minimized ? WindowState.Normal : _before.State;
    }
}

/// <summary>A small card: this program is locked, and when it opens.</summary>
internal static class LockedNotice
{
    private static Window? _open;

    public static void Show(string label, DateTime? at, bool limit, Action openApp)
    {
        _open?.Close();
        static TextBlock Text(string t, double size, FontWeight w) => new()
        { Text = t, FontSize = size, FontWeight = w, Foreground = MainWindow.Dark ? Brushes.White : new SolidColorBrush(Color.FromRgb(0x2A, 0x2E, 0x43)), TextWrapping = TextWrapping.Wrap, TextAlignment = TextAlignment.Center, Margin = new Thickness(0, 4, 0, 4) };
        string Clock(DateTime t) => $"{(t.Hour % 12 == 0 ? 12 : t.Hour % 12)}:{t.Minute:00} {(t.Hour < 12 ? "ص" : "م")}";
        var box = new StackPanel { Margin = new Thickness(28), FlowDirection = FlowDirection.RightToLeft };
        box.Children.Add(Text(limit ? $"وقت «{label}» خلص" : $"«{label}» مقفول", 22, FontWeights.Bold));
        box.Children.Add(Text(limit ? "هيفتح تاني بكرة" : at is { } t ? $"هيفتح {(t.Date == DateTime.Today ? "" : t.Date == DateTime.Today.AddDays(1) ? "بكرة " : $"يوم {t.Day}/{t.Month} ")}الساعة {Clock(t)}" : "الفتح من عند الشخص اللي بيقفلك", 16, FontWeights.Normal));
        var go = new Border
        {
            Background = new SolidColorBrush(MainWindow.Dark ? Color.FromRgb(0x22, 0xE0, 0xC6) : Color.FromRgb(0x4C, 0x5B, 0xDC)), CornerRadius = new CornerRadius(14), Padding = new Thickness(0, 12, 0, 12),
            Margin = new Thickness(0, 14, 0, 0), Cursor = System.Windows.Input.Cursors.Hand,
            Child = new TextBlock { Text = "شوف مهامك", FontSize = 16, FontWeight = FontWeights.SemiBold, TextAlignment = TextAlignment.Center, Foreground = new SolidColorBrush(MainWindow.Dark ? Color.FromRgb(9, 16, 46) : Colors.White) },
        };
        box.Children.Add(go);
        var w = new Window
        {
            WindowStyle = WindowStyle.None, AllowsTransparency = true, Background = Brushes.Transparent, ShowInTaskbar = false, Topmost = true, ShowActivated = false,
            Width = 380, SizeToContent = SizeToContent.Height, WindowStartupLocation = WindowStartupLocation.CenterScreen, FontFamily = new FontFamily("Segoe UI"),
            Content = new Border { Background = new SolidColorBrush(MainWindow.Dark ? Color.FromRgb(0x23, 0x21, 0x52) : Colors.White), BorderBrush = new SolidColorBrush(MainWindow.Dark ? Color.FromRgb(0x3E, 0x3A, 0x82) : Color.FromRgb(0xD5, 0xD8, 0xEC)), BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(24), Child = box },
        };
        go.MouseLeftButtonUp += (_, _) => { w.Close(); openApp(); };
        w.MouseLeftButtonUp += (_, _) => w.Close();
        w.Closed += (_, _) => { if (_open == w) _open = null; };
        var gone = new DispatcherTimer { Interval = TimeSpan.FromSeconds(8) };
        gone.Tick += (_, _) => { gone.Stop(); if (_open == w) w.Close(); };
        gone.Start();
        _open = w; w.Show();
    }
}

/// <summary>The alarm sound: made here, looped by Windows.</summary>
internal sealed class Beeper
{
    private System.Media.SoundPlayer? _player;

    public void Start()
    {
        if (_player is not null) return;
        _player = new System.Media.SoundPlayer(new MemoryStream(Wave()));
        try { _player.PlayLooping(); } catch { /* no sound device */ }
    }
    public void Stop() { try { _player?.Stop(); } catch { } _player?.Dispose(); _player = null; }

    private static byte[] Wave()
    {
        const int rate = 22050; var total = (int)(rate * 1.6);
        using var ms = new MemoryStream(); using var w = new BinaryWriter(ms);
        w.Write("RIFF"u8); w.Write(36 + total * 2); w.Write("WAVEfmt "u8); w.Write(16); w.Write((short)1); w.Write((short)1);
        w.Write(rate); w.Write(rate * 2); w.Write((short)2); w.Write((short)16); w.Write("data"u8); w.Write(total * 2);
        double[] notes = { 880, 1109, 1319, 1760 };
        for (var i = 0; i < total; i++)
        {
            var t = i / (double)rate; var n = (int)(t / .2); var into = t - n * .2; var v = 0.0;
            if (n < 4) v = Math.Sin(2 * Math.PI * notes[n] * t) * Math.Min(1, into / .01) * Math.Min(1, (.2 - into) / .04);
            w.Write((short)(v * 26000));
        }
        return ms.ToArray();
    }
}
