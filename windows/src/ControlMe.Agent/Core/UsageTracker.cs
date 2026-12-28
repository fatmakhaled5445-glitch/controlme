using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Win32;

namespace ControlMe.Agent.Core;

/// <summary>
/// Tracks which program is in the foreground over time, so the computer
/// reports the same usage analytics the phone does (screen time, per-app
/// seconds, opens, busiest hours). Mirrors the Android UsageTracker:
/// seconds per app per day, plus a per-day stats block (unlocks from
/// session unlocks, first/last activity, a 24-hour histogram, and per-app
/// opens). Data is sampled every few seconds, kept per day in a small
/// JSON file next to the agent, and uploaded to the same usage tables.
///
/// What is uploaded is the program's name and times only. The sites and
/// window titles in <see cref="SiteLog"/> stay on this computer.
///
/// Time counts while the computer is open (screen on, not locked), touched
/// or not: see <see cref="UsageClock"/>.
/// </summary>
public sealed class UsageTracker : IDisposable
{
    private const int SampleSeconds = 3;
    private const int KeepDays = 45;

    private readonly string _path;
    private readonly AgentLogger _log;
    private readonly object _lock = new();
    private readonly System.Threading.Timer _timer;
    private readonly Dictionary<string, DayData> _days;
    private HashSet<string> _finalized;

    private readonly UsageClock _clock = new();
    private int _sampling;
    public SiteLog Sites { get; } = new();

    private string? _lastKey;
    private (string Key, string Label, string? Path) _front = ("explorer.exe", "Windows Explorer", null);
    private bool _locked;

    public UsageTracker(AgentLogger log)
    {
        _log = log;
        var dir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "ControlMe");
        Directory.CreateDirectory(dir);
        _path = Path.Combine(dir, "usage.json");
        (_days, _finalized) = Load();

        // Count a Windows session unlock as one "unlock", the closest
        // match to the phone's screen unlock. Also pause counting while
        // the session is locked, so a locked laptop adds no screen time.
        try
        {
            SystemEvents.SessionSwitch += OnSessionSwitch;
            _locked = false;
        }
        catch { /* headless/service context: session events unavailable */ }

        _timer = new System.Threading.Timer(_ => SafeSample(), null,
            TimeSpan.FromSeconds(SampleSeconds), TimeSpan.FromSeconds(SampleSeconds));
    }

    private void OnSessionSwitch(object? s, SessionSwitchEventArgs e)
    {
        lock (_lock)
        {
            if (e.Reason == SessionSwitchReason.SessionLock) _locked = true;
            else if (e.Reason == SessionSwitchReason.SessionUnlock)
            {
                _locked = false;
                if (Wall.Settled) Day(Today()).Unlocks++;
            }
        }
    }

    private void SafeSample()
    {
        // The timer does not wait for a slow sample; two at once would
        // count the same seconds twice.
        if (System.Threading.Interlocked.Exchange(ref _sampling, 1) == 1) return;
        try { Sample(); }
        catch (Exception ex) { _log.Warn($"Usage sample failed: {ex.Message}"); }
        finally { System.Threading.Interlocked.Exchange(ref _sampling, 0); }
    }

    private void Sample()
    {
        bool locked;
        lock (_lock) locked = _locked;
        // Always advance the clock, so time spent locked or with the screen
        // off is dropped and not added to the next program.
        var idle = UserPresence.IdleMs();
        var step = _clock.Advance(Environment.TickCount64, ScreenState.On || idle < UsageClock.IdleLimitMs, locked);
        if (locked || step == 0) return;
        // «عاداتك» asks when she was really there (sleep, last look), so a
        // computer left on at night must not look like a person awake.
        var present = idle < UsageClock.IdleLimitMs || UserPresence.DisplayKeptOn();

        var hwnd = NativeMethods.GetForegroundWindow();
        string key = "", label = ""; string? exePath = null;
        if (hwnd != IntPtr.Zero && !NativeMethods.IsIconic(hwnd))
        {
            NativeMethods.GetWindowThreadProcessId(hwnd, out var pid);
            try
            {
                using var p = Process.GetProcessById((int)pid);
                key = p.ProcessName.ToLowerInvariant() + ".exe";
                if (UsageClock.IsLockScreen(key)) return;
                label = key == UsageClock.Me ? "محاميحو" : FriendlyLabel(p, p.ProcessName);
                // Full path, for extracting the program's real icon (best effort).
                try { exePath = p.MainModule?.FileName; } catch { /* elevated/system */ }
            }
            catch { key = ""; } // process vanished
        }
        // The start menu, the search box, no window at all: the computer is
        // still open, so it goes on under the program that was there before.
        var program = key.Length > 0 && !UsageClock.IsSystemSurface(key);
        if (!program) (key, label, exePath) = _front;
        else _front = (key, label, exePath);

        lock (_lock)
        {
            // The clock is not checked yet: write it down when it is.
            _held.Add((Environment.TickCount64, step, key, label, exePath, present));
            if (Wall.Settled) WriteHeld();
            else if (_held.Count > 20_000) _held.RemoveAt(0);
        }
        if (!program || key == UsageClock.Me) return;
        var title = new System.Text.StringBuilder(512);
        NativeMethods.GetWindowText(hwnd, title, title.Capacity);
        Sites.Look(hwnd, key, label, title.ToString(), step);
    }

    private readonly List<(long Tick, int Step, string Key, string Label, string? Path, bool Present)> _held = new();

    /// <summary>Call inside the lock, with the clock settled.</summary>
    private void WriteHeld()
    {
        var zero = Wall.NowMs - Environment.TickCount64;
        foreach (var h in _held) Write(zero + h.Tick, h.Step, h.Key, h.Label, h.Path, h.Present);
        _held.Clear();
    }

    private void Write(long now, int step, string key, string label, string? exePath, bool present)
    {
        var at = DateTimeOffset.FromUnixTimeMilliseconds(now).LocalDateTime;
        var d = Day(at.ToString("yyyy-MM-dd"));
        if (d.FirstMs == 0) d.FirstMs = now;
        d.LastMs = now;
        d.Hourly[at.Hour] += step;

        if (!d.Apps.TryGetValue(key, out var app))
        {
            app = new AppAgg { Label = label };
            d.Apps[key] = app;
        }
        app.Seconds += step;
        if (!string.IsNullOrEmpty(label)) app.Label = label;
        if (string.IsNullOrEmpty(app.Path) && !string.IsNullOrEmpty(exePath)) app.Path = exePath;

        // An "open" = the foreground app changed to this one.
        if (_lastKey != key)
        {
            d.Opens[key] = d.Opens.TryGetValue(key, out var o) ? o + 1 : 1;
            _lastKey = key;
        }
        // Stretches of use, for «عاداتك». Stay here; only a small summary leaves.
        if (!present) return;
        var from = now - step * 1000L;
        if (d.Segs.Count > 0 && d.Segs[^1] is var g && g.K == key && from - g.E < 15_000) g.E = now;
        else if (d.Segs.Count < 4000) d.Segs.Add(new Seg { K = key, S = from, E = now });
    }

    private static string FriendlyLabel(Process p, string fallback)
    {
        try
        {
            var desc = p.MainModule?.FileVersionInfo.FileDescription;
            if (!string.IsNullOrWhiteSpace(desc)) return desc!.Trim();
        }
        catch { /* access denied for some system/elevated processes */ }
        // Title-case the process name as a last resort ("chrome" → "Chrome").
        return fallback.Length > 0 ? char.ToUpperInvariant(fallback[0]) + fallback[1..] : fallback;
    }

    private static string Today() => Wall.Now.ToString("yyyy-MM-dd");

    private DayData Day(string day)
    {
        if (!_days.TryGetValue(day, out var d)) { d = new DayData(); _days[day] = d; }
        return d;
    }

    // ---- read side (UI + upload) ----

    public string TodayKey() => Today();

    /// <summary>Every program seen in the kept days, with its readable name.</summary>
    public List<(string Key, string Label)> KnownApps()
    {
        lock (_lock)
            return _days.OrderByDescending(d => d.Key).SelectMany(d => d.Value.Apps)
                .Where(a => a.Value.Seconds >= 10).GroupBy(a => a.Key).Select(g => (g.Key, g.First().Value.Label)).ToList();
    }

    /// <summary>All programs of a day, most used first.</summary>
    public List<(string Key, string Label, long Seconds, int Opens)> AppsOf(string day)
    {
        lock (_lock)
            return !_days.TryGetValue(day, out var d) ? new() : d.Apps.OrderByDescending(a => a.Value.Seconds)
                .Select(a => (a.Key, a.Value.Label, (long)a.Value.Seconds, d.Opens.GetValueOrDefault(a.Key))).ToList();
    }

    /// <summary>Every stretch of use of the last days.</summary>
    public object Timeline(int days)
    {
        lock (_lock)
        {
            var list = Enumerable.Range(0, days + 1).Select(i => Wall.Now.Date.AddDays(i - days).ToString("yyyy-MM-dd")).Where(_days.ContainsKey).Select(x => _days[x]).ToList();
            var labels = new Dictionary<string, string>();
            foreach (var a in list.SelectMany(x => x.Apps)) labels[a.Key] = a.Value.Label;
            var stops = LocalState.Get("alarm_stops").Split(',', StringSplitOptions.RemoveEmptyEntries).Select(long.Parse).ToArray();
            return new { now = Wall.NowMs, segs = list.SelectMany(x => x.Segs).Select(x => new object[] { x.S, x.E, x.K }).ToList(), sessions = Array.Empty<object>(), labels, stops, pauses = JsonSerializer.Deserialize<JsonElement>(Daily.PauseLog()) };
        }
    }

    /// <summary>Someone switched the alarm off (it did not just give up).</summary>
    public static void AlarmStopped() => LocalState.Set("alarm_stops", string.Join(',', LocalState.Get("alarm_stops").Split(',', StringSplitOptions.RemoveEmptyEntries).TakeLast(19).Append(Wall.NowMs.ToString())));

    /// <summary>The rest of a day's numbers, for the statistics page.</summary>
    public (int Unlocks, long First, long Last, long[] Hourly, Dictionary<string, int> Opens, Dictionary<string, int> Blocked) MoreOf(string day)
    {
        lock (_lock)
            return _days.TryGetValue(day, out var d) ? (d.Unlocks, d.FirstMs, d.LastMs, (long[])d.Hourly.Clone(), new(d.Opens), new(d.Blocked)) : (0, 0, 0, new long[24], new(), new());
    }

    public string? PathOf(string key)
    {
        lock (_lock)
            return _days.Values.Select(d => d.Apps.TryGetValue(key, out var a) ? a.Path : null).LastOrDefault(p => !string.IsNullOrEmpty(p));
    }

    /// <summary>Total screen seconds for a day.</summary>
    public long TotalSeconds(string day)
    {
        lock (_lock) return _days.TryGetValue(day, out var d) ? (long)d.Apps.Values.Sum(a => a.Seconds) : 0;
    }

    public IReadOnlyList<(string Key, string Label, long Seconds)> TopApps(string day, int take)
    {
        lock (_lock)
        {
            if (!_days.TryGetValue(day, out var d)) return Array.Empty<(string, string, long)>();
            return d.Apps.OrderByDescending(a => a.Value.Seconds).Take(take)
                .Select(a => (a.Key, a.Value.Label, (long)a.Value.Seconds)).ToList();
        }
    }

    public long[] HourlyFor(string day)
    {
        lock (_lock)
            return _days.TryGetValue(day, out var d) ? (long[])d.Hourly.Clone() : new long[24];
    }

    /// <summary>Session unlocks counted on a day.</summary>
    public int UnlocksFor(string day)
    {
        lock (_lock) return _days.TryGetValue(day, out var d) ? d.Unlocks : 0;
    }

    /// <summary>Total blocked-app open attempts counted on a day.</summary>
    public int BlockedTotalFor(string day)
    {
        lock (_lock) return _days.TryGetValue(day, out var d) ? d.Blocked.Values.Sum() : 0;
    }

    /// <summary>App switches ("opens") counted on a day.</summary>
    public int OpensTotalFor(string day)
    {
        lock (_lock) return _days.TryGetValue(day, out var d) ? d.Opens.Values.Sum() : 0;
    }

    /// <summary>Seconds this app was in the foreground on a day (0 if none).</summary>
    public long SecondsForApp(string day, string appKey)
    {
        lock (_lock)
            return _days.TryGetValue(day, out var d) && d.Apps.TryGetValue(appKey, out var a)
                ? (long)a.Seconds : 0;
    }

    public IReadOnlyList<(string Day, long Seconds)> LastDays(int n)
    {
        lock (_lock)
        {
            var list = new List<(string, long)>();
            for (var i = n - 1; i >= 0; i--)
            {
                var day = Wall.Now.Date.AddDays(-i).ToString("yyyy-MM-dd");
                list.Add((day, _days.TryGetValue(day, out var d) ? (long)d.Apps.Values.Sum(a => a.Seconds) : 0));
            }
            return list;
        }
    }

    /// <summary>Today's upload payload, or null if nothing to send.</summary>
    public object? TodayPayload() => PayloadFor(Today());

    /// <summary>Today's apps that have a known executable path, for icon
    /// extraction: (app_key, exe path).</summary>
    public IReadOnlyList<(string Key, string Path)> TodayAppPaths()
    {
        lock (_lock)
        {
            if (!_days.TryGetValue(Today(), out var d)) return Array.Empty<(string, string)>();
            return d.Apps
                .Where(a => !string.IsNullOrEmpty(a.Value.Path))
                .Select(a => (a.Key, a.Value.Path!))
                .ToList();
        }
    }

    /// <summary>Past days (1..3 back) not yet uploaded as final, one each.
    /// Mirrors the phone sending final numbers for days that ended while
    /// the device may have been offline. Marks them finalized.</summary>
    public List<object> PendingFinalPayloads()
    {
        var result = new List<object>();
        lock (_lock)
        {
            for (var i = 1; i <= 3; i++)
            {
                var day = Wall.Now.Date.AddDays(-i).ToString("yyyy-MM-dd");
                if (_finalized.Contains(day) || !_days.ContainsKey(day)) continue;
                var p = PayloadFor(day);
                if (p is not null) result.Add(p);
            }
        }
        return result;
    }

    /// <summary>The server's last "start from zero" that this computer has carried out.</summary>
    public static long ResetDone => long.TryParse(LocalState.Get("usage_reset"), out var v) ? v : 0;

    /// <summary>Forget everything counted so far. What came before belongs to
    /// another account or was set back to zero.</summary>
    public void StartOver(long reset = 0)
    {
        lock (_lock)
        {
            // Days that began after the reset hold nothing old: keep them.
            var last = reset == 0 ? "9999" : DateTimeOffset.FromUnixTimeMilliseconds(reset).LocalDateTime.ToString("yyyy-MM-dd");
            foreach (var k in _days.Keys.Where(k => string.CompareOrdinal(k, last) <= 0).ToList()) _days.Remove(k);
            _finalized.Clear(); _held.Clear(); _lastKey = null; Save();
        }
        Sites.Clear();
        LocalState.Set("usage_reset", reset.ToString());
        LocalState.Set("alarm_stops", "");
        LocalState.Set("pause_log", "");
    }

    public void MarkFinalized(string day)
    {
        lock (_lock) { _finalized.Add(day); Save(); }
    }

    public void Flush() { lock (_lock) Save(); Sites.Save(); }

    private object? PayloadFor(string day)
    {
        lock (_lock)
        {
            if (!_days.TryGetValue(day, out var d) || d.Apps.Count == 0) return null;
            return new Dictionary<string, object>
            {
                ["day"] = day,
                ["usage_reset"] = ResetDone,
                ["stats"] = new Dictionary<string, object>
                {
                    ["unlocks"] = d.Unlocks,
                    ["screen_ons"] = d.Unlocks,
                    ["first_use_ms"] = d.FirstMs,
                    ["last_use_ms"] = d.LastMs,
                    ["hourly"] = d.Hourly,
                    ["opens"] = d.Opens,
                    ["blocked"] = d.Blocked,
                },
                ["items"] = d.Apps.OrderByDescending(a => a.Value.Seconds).Take(100)
                    .Select(a => new Dictionary<string, object>
                    {
                        ["app_key"] = a.Key,
                        ["app_label"] = a.Value.Label,
                        ["seconds"] = (long)a.Value.Seconds,
                    }).ToList(),
            };
        }
    }

    /// <summary>Record a blocked-app open attempt (called by AppBlocker).</summary>
    public void RecordBlocked(string appKey)
    {
        lock (_lock)
        {
            if (!Wall.Settled) return;
            var d = Day(Today());
            d.Blocked[appKey] = d.Blocked.TryGetValue(appKey, out var v) ? v + 1 : 1;
        }
    }

    // ---- persistence ----

    private (Dictionary<string, DayData>, HashSet<string>) Load()
    {
        try
        {
            if (File.Exists(_path))
            {
                var store = JsonSerializer.Deserialize<Store>(File.ReadAllText(_path));
                // An hour has 3600 seconds; a clock that jumped back once wrote more.
                foreach (var d in store?.Days.Values ?? Enumerable.Empty<DayData>())
                    for (var h = 0; h < d.Hourly.Length; h++) d.Hourly[h] = Math.Min(d.Hourly[h], 3600);
                if (store?.Days is not null)
                    return (store.Days, store.Finalized ?? new HashSet<string>());
            }
        }
        catch (Exception ex) { _log.Warn($"Usage store unreadable, starting fresh: {ex.Message}"); }
        return (new Dictionary<string, DayData>(), new HashSet<string>());
    }

    private void Save()
    {
        if (!Wall.Settled) return; // a clock in the wrong year would throw good days away
        // Drop days older than KeepDays so the file stays small.
        var cutoff = Wall.Now.Date.AddDays(-KeepDays).ToString("yyyy-MM-dd");
        foreach (var k in _days.Keys.Where(k => string.CompareOrdinal(k, cutoff) < 0).ToList())
            _days.Remove(k);
        _finalized.RemoveWhere(k => string.CompareOrdinal(k, cutoff) < 0);
        var recent = Wall.Now.Date.AddDays(-9).ToString("yyyy-MM-dd");
        foreach (var k in _days.Where(k => string.CompareOrdinal(k.Key, recent) < 0)) k.Value.Segs.Clear();
        try
        {
            File.WriteAllText(_path, JsonSerializer.Serialize(new Store { Days = _days, Finalized = _finalized }));
        }
        catch (Exception ex) { _log.Warn($"Usage store not saved: {ex.Message}"); }
    }

    public void Dispose()
    {
        try { SystemEvents.SessionSwitch -= OnSessionSwitch; } catch { }
        _timer.Dispose();
        Flush();
    }

    private sealed class Store
    {
        public Dictionary<string, DayData> Days { get; set; } = new();
        public HashSet<string> Finalized { get; set; } = new();
    }

    private sealed class DayData
    {
        public Dictionary<string, AppAgg> Apps { get; set; } = new();
        public int Unlocks { get; set; }
        public long FirstMs { get; set; }
        public long LastMs { get; set; }
        public long[] Hourly { get; set; } = new long[24];
        public Dictionary<string, int> Opens { get; set; } = new();
        public Dictionary<string, int> Blocked { get; set; } = new();
        public List<Seg> Segs { get; set; } = new();
    }

    private sealed class Seg { public string K { get; set; } = ""; public long S { get; set; } public long E { get; set; } }

    private sealed class AppAgg
    {
        public string Label { get; set; } = string.Empty;
        public string? Path { get; set; }
        public double Seconds { get; set; }
        // Per-activity seconds from the window title (local only, not uploaded).
        public Dictionary<string, double> Details { get; set; } = new();
    }
}

/// <summary>Is someone at the computer?</summary>
internal static class UserPresence
{
    [StructLayout(LayoutKind.Sequential)]
    private struct LastInputInfo { public uint Size; public uint Time; }

    [DllImport("user32.dll")]
    private static extern bool GetLastInputInfo(ref LastInputInfo info);

    // Level 16 = SystemExecutionState: what running programs asked Windows
    // to keep awake. Video players and calls keep the display on.
    [DllImport("powrprof.dll")]
    private static extern uint CallNtPowerInformation(int level, IntPtr input, uint inputSize,
        out uint output, uint outputSize);

    private const uint DisplayRequired = 0x2;

    /// <summary>Milliseconds since the last mouse/keyboard input.</summary>
    public static long IdleMs()
    {
        var info = new LastInputInfo { Size = (uint)Marshal.SizeOf<LastInputInfo>() };
        if (!GetLastInputInfo(ref info)) return 0; // unknown: keep counting
        // Both are 32-bit counters that wrap together after 49 days.
        return unchecked((uint)Environment.TickCount - info.Time);
    }

    public static bool DisplayKeptOn()
    {
        try
        {
            return CallNtPowerInformation(16, IntPtr.Zero, 0, out var state, sizeof(uint)) == 0 &&
                   (state & DisplayRequired) != 0;
        }
        catch { return false; }
    }
}

/// <summary>Is the screen lit? Windows says so whenever it changes.</summary>
internal static class ScreenState
{
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate uint Changed(IntPtr context, uint type, IntPtr setting);
    [StructLayout(LayoutKind.Sequential)]
    private struct Subscribe { public Changed Callback; public IntPtr Context; }

    [DllImport("powrprof.dll")]
    private static extern uint PowerSettingRegisterNotification(ref Guid setting, uint flags, ref Subscribe to, out IntPtr handle);

    private static volatile bool _on = true; // not told: keep counting
    private static Subscribe _me = new() { Callback = Heard };

    static ScreenState()
    {
        // GUID_CONSOLE_DISPLAY_STATE: 0 off, 1 on, 2 dimmed. Told once at the start too.
        var state = new Guid("6fe69556-704a-47a0-8f24-c28d936fda47");
        try { PowerSettingRegisterNotification(ref state, 2 /* a function, not a window */, ref _me, out _); } catch { }
    }

    public static bool On => _on;

    // POWERBROADCAST_SETTING: which setting (16 bytes), length (4), value.
    private static uint Heard(IntPtr context, uint type, IntPtr setting)
    {
        try { if (setting != IntPtr.Zero) _on = Marshal.ReadInt32(setting, 20) != 0; } catch { }
        return 0;
    }
}
