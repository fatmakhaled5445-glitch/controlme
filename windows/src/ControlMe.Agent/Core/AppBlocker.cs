using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Threading;
using Microsoft.Data.Sqlite;

namespace ControlMe.Agent.Core;

/// <summary>
/// User-level app blocking (no admin required).
///
/// How it works: every 2s the watcher enumerates running processes and
/// kills any whose executable matches an ACTIVE rule (see AppRule.IsActiveNow
/// for schedule handling). Rules persist in a local SQLite DB so enforcement
/// survives reboots and network outages; the backend re-syncs them on connect.
///
/// Honest limits (see README):
///  - A determined user can kill this agent process itself — real tamper-proof
///    enforcement needs AppLocker / Software Restriction Policies, which are
///    admin-only and opt-in (ApplyAppLockerPolicy, below, is intentionally
///    NOT implemented: it writes machine policy and must only run after an
///    explicit admin opt-in step).
///  - Killing a process is a race: a blocked app may flash briefly before
///    it is terminated. This is the documented MVP behaviour.
/// </summary>
public sealed class AppBlocker : IDisposable
{
    /// <summary>Raised with the executable name each time a blocked app is
    /// stopped, so the usage tracker can count it like the phone does.</summary>
    public event Action<string>? BlockedAttempt;

    /// <summary>Raised when a locked program was closed: name, its label, when
    /// it opens (null = not by itself), and whether it was the daily limit.</summary>
    public event Action<string, string, DateTime?, bool>? Closed;

    /// <summary>Today's seconds of a program, for the daily limits.</summary>
    public Func<string, long>? SecondsToday { get; set; }
    private Dictionary<string, int> _limits = new(StringComparer.OrdinalIgnoreCase);

    // Never closed, whatever a rule says: Windows itself, and this app with
    // the part of Windows that draws it.
    private static readonly HashSet<string> Protected = new(StringComparer.OrdinalIgnoreCase)
    {
        "explorer.exe", "controlme.agent.exe", "msedgewebview2.exe", "taskmgr.exe", "systemsettings.exe",
        "applicationframehost.exe", "svchost.exe", "csrss.exe", "winlogon.exe", "wininit.exe", "services.exe", "lsass.exe",
        "dwm.exe", "smss.exe", "sihost.exe", "ctfmon.exe", "textinputhost.exe", "searchhost.exe", "shellexperiencehost.exe",
        "startmenuexperiencehost.exe", "logonui.exe", "lockapp.exe", "conhost.exe", "runtimebroker.exe",
    };
    public static bool IsProtected(string executable) => Protected.Contains(Normalise(executable));

    private readonly AgentLogger _log;
    private readonly System.Threading.Timer _timer;
    private readonly string _dbPath;
    private readonly object _lock = new();
    private List<AppRule> _rules = new();
    // LOCK_APP command locks: device-local, persisted, and NOT backend
    // rules. They must survive SyncRules — previously LOCK_APP added a
    // plain local rule, the next backend sync (one poll cycle later)
    // replaced the local set, and the "locked" app silently reopened
    // seconds after the command acked success.
    private HashSet<string> _commandLocks = new(StringComparer.OrdinalIgnoreCase);

    public AppBlocker(AgentLogger log)
    {
        _log = log;
        _dbPath = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "ControlMe", "rules.db");
        Directory.CreateDirectory(Path.GetDirectoryName(_dbPath)!);
        EnsureSchema();
        _rules = LoadRules();
        _commandLocks = LoadCommandLocks();
        _timer = new Timer(_ => EnforceOnce(), null, TimeSpan.Zero, TimeSpan.FromSeconds(2));
    }

    public IReadOnlyList<AppRule> Rules
    {
        get { lock (_lock) return _rules.ToList(); }
    }

    public void Block(string executable)
    {
        Upsert(new AppRule { Executable = Normalise(executable), Blocked = true });
        _log.Info($"Rule added: block {executable}");
    }

    /// <summary>LOCK_APP: lock until an UNLOCK_APP (or ALLOW_APP) command
    /// arrives. Persisted separately from backend rules so a rule sync
    /// can never silently cancel it.</summary>
    public void LockCommand(string executable)
    {
        var exe = Normalise(executable);
        lock (_lock)
        {
            _commandLocks.Add(exe);
            SaveCommandLocks();
        }
        _log.Info($"LOCK_APP: {exe} locked until unlocked");
    }

    /// <summary>UNLOCK_APP: removes the command lock only. A backend
    /// block rule for the same app still applies afterwards; the caller
    /// reports the resulting state honestly via IsBlocked.</summary>
    public void UnlockCommand(string executable)
    {
        var exe = Normalise(executable);
        lock (_lock)
        {
            _commandLocks.Remove(exe);
            SaveCommandLocks();
        }
        _log.Info($"UNLOCK_APP: command lock removed for {exe}");
    }

    public bool IsCommandLocked(string executable)
    {
        lock (_lock) return _commandLocks.Contains(Normalise(executable));
    }

    /// <summary>TEMP_LOCK: block until now+duration. Returns the expiry,
    /// or null when a permanent/scheduled block already covers the app
    /// (that rule is left untouched, so the temp lock cannot downgrade it
    /// to an expiring one). Re-issuing extends, never shortens.</summary>
    public DateTimeOffset? TempLock(string executable, TimeSpan duration)
    {
        var exe = Normalise(executable);
        lock (_lock)
        {
            var mine = _rules.Where(r => string.Equals(r.Executable, exe, StringComparison.OrdinalIgnoreCase)).ToList();
            var existing = mine.FirstOrDefault(r => r.Blocked && r.BlockedUntil is null && r.Until is null && r.AllowedFrom is null && r.ActiveDays is null)
                ?? mine.FirstOrDefault(r => r.BlockedUntil is not null);
            if (existing is { Blocked: true, BlockedUntil: null, Until: null, AllowedFrom: null, ActiveDays: null }) return null;
            var until = DateTimeOffset.UtcNow + duration;
            if (existing?.BlockedUntil is { } prev && prev > until) until = prev;
            // Timed rules (every night…) stay next to it.
            _rules.RemoveAll(r => r.BlockedUntil is not null &&
                string.Equals(r.Executable, exe, StringComparison.OrdinalIgnoreCase));
            _rules.Add(new AppRule
            {
                Executable = exe,
                DisplayName = existing?.DisplayName ?? string.Empty,
                Blocked = true,
                BlockedUntil = until,
            });
            SaveRules();
            _log.Info($"TEMP_LOCK: {exe} blocked until {until:u}");
            return until;
        }
    }

    public void Allow(string executable)
    {
        // ALLOW_APP is an explicit allow: it also clears any LOCK_APP
        // command lock, so the app really becomes usable. (The backend
        // block row is deleted by command-engine when the command is
        // issued, so the next sync agrees.)
        UnlockCommand(executable);
        Upsert(new AppRule { Executable = Normalise(executable), Blocked = false });
        _log.Info($"Rule added: allow {executable}");
    }

    /// <summary>Unlinking: forget every rule and lock, so nothing stays
    /// blocked with nobody left who could lift it.</summary>
    public void ClearAll()
    {
        lock (_lock)
        {
            _rules = new();
            _commandLocks.Clear();
            SaveRules();
            SaveCommandLocks();
        }
        _log.Info("All app rules and locks cleared.");
    }

    public void SyncRules(IEnumerable<AppRule> rules)
    {
        lock (_lock)
        {
            var synced = rules.Select(r => new AppRule
            {
                Executable = Normalise(r.Executable),
                DisplayName = r.DisplayName,
                Blocked = r.Blocked,
                AllowedFrom = r.AllowedFrom,
                AllowedUntil = r.AllowedUntil,
                ActiveDays = r.ActiveDays is null ? null : new HashSet<int>(r.ActiveDays),
                Until = r.Until,
            }).ToList();
            // TEMP_LOCK is a command, not a backend rule: a rule sync must
            // not silently cancel an unexpired temp lock. It survives
            // unless the backend now has a permanent/scheduled block for
            // the same app, which dominates it anyway.
            var now = DateTimeOffset.UtcNow;
            foreach (var temp in _rules.Where(r =>
                         r.BlockedUntil is { } u && u > now).ToList())
            {
                var covered = synced.Any(r => r.Blocked && r.Until is null && r.AllowedFrom is null && r.ActiveDays is null &&
                    string.Equals(r.Executable, temp.Executable,
                        StringComparison.OrdinalIgnoreCase));
                if (covered) continue;
                synced.Add(temp);
            }
            _rules = synced;
            SaveRules();
        }
    }

    public bool IsBlocked(string executable)
    {
        var exe = Normalise(executable);
        if (Protected.Contains(exe)) return false;
        lock (_lock)
            if (_commandLocks.Contains(exe) || _rules.Any(r => r.IsActiveNow &&
                    string.Equals(r.Executable, exe, StringComparison.OrdinalIgnoreCase))) return true;
        return LimitReached(exe);
    }

    /// <summary>Minutes per day per program, from the last sync.</summary>
    public void SyncLimits(Dictionary<string, int> limits) { lock (_lock) _limits = limits; }

    private bool LimitReached(string exe)
    {
        int minutes;
        lock (_lock) if (!_limits.TryGetValue(exe, out minutes)) return false;
        return SecondsToday is { } f && f(exe) >= minutes * 60L;
    }

    // A program that was already open gets asked to close, so it can offer to
    // save; it is stopped if it is still there after this long.
    private static readonly TimeSpan SaveTime = TimeSpan.FromSeconds(20);
    private readonly Dictionary<int, DateTime> _asked = new();
    private int _enforcing;

    private void EnforceOnce()
    {
        // The timer does not wait for a slow round.
        if (Interlocked.Exchange(ref _enforcing, 1) == 1) return;
        try { Enforce(); }
        catch (Exception ex) { _log.Error($"Lock check failed: {ex.Message}"); }
        finally { Interlocked.Exchange(ref _enforcing, 0); }
    }

    private void Enforce()
    {
        List<AppRule> active;
        HashSet<string> locked;
        lock (_lock)
        {
            // Finished TEMP_LOCKs open by themselves, also after a restart.
            if (_rules.RemoveAll(r => r.BlockedUntil is { } u && u <= DateTimeOffset.UtcNow) > 0) SaveRules();
            active = _rules.Where(r => r.IsActiveNow).ToList();
            locked = new HashSet<string>(_commandLocks, StringComparer.OrdinalIgnoreCase);
            foreach (var r in active) locked.Add(r.Executable);
            foreach (var k in _limits.Keys) if (LimitReached(k)) locked.Add(k);
        }
        locked.RemoveWhere(IsProtected);
        if (locked.Count == 0) { _asked.Clear(); return; }

        var told = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var process in Process.GetProcesses())
        {
            using (process)
            {
                string name;
                try { name = Normalise(process.ProcessName + ".exe"); } catch { continue; }
                if (!locked.Contains(name)) continue;
                try
                {
                    if (process.SessionId != Process.GetCurrentProcess().SessionId) continue;
                    var wasOpen = false;
                    try { wasOpen = DateTime.Now - process.StartTime > TimeSpan.FromSeconds(12); } catch { }
                    if (wasOpen && process.MainWindowHandle != IntPtr.Zero)
                    {
                        if (!_asked.TryGetValue(process.Id, out var since))
                        {
                            _asked[process.Id] = DateTime.UtcNow;
                            Tell(name, active, told);
                            process.CloseMainWindow();
                            continue;
                        }
                        if (DateTime.UtcNow - since < SaveTime) continue;
                    }
                    // Helper processes of a window that is still being saved.
                    else if (wasOpen && _asked.Values.Any(t => DateTime.UtcNow - t < SaveTime)) continue;
                    process.Kill(entireProcessTree: true);
                    Tell(name, active, told);
                    _log.Info($"Locked program closed: {name}");
                }
                catch (Exception ex) { _log.Warn($"Could not close {name}: {ex.Message}"); }
            }
        }
        foreach (var id in _asked.Where(a => DateTime.UtcNow - a.Value > TimeSpan.FromMinutes(2)).Select(a => a.Key).ToList()) _asked.Remove(id);
    }

    private void Tell(string exe, List<AppRule> active, HashSet<string> told)
    {
        if (!told.Add(exe)) return;
        LogBlockEvent(exe);
        var mine = active.Where(r => string.Equals(r.Executable, exe, StringComparison.OrdinalIgnoreCase)).ToList();
        var times = mine.Select(r => r.OpensAt(DateTime.Now)).ToList();
        bool command; lock (_lock) command = _commandLocks.Contains(exe);
        Closed?.Invoke(exe, mine.Select(r => r.DisplayName).FirstOrDefault(n => n.Length > 0) ?? exe[..^4],
            command || times.Count == 0 || times.Contains(null) ? null : times.Max(), mine.Count == 0 && !command);
    }

    private static string Normalise(string exe)
        => exe.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ? exe.ToLowerInvariant()
                                                                     : exe.ToLowerInvariant() + ".exe";

    // --- Local persistence (SQLite) ---------------------------------------
    private void EnsureSchema()
    {
        using var conn = new SqliteConnection($"Data Source={_dbPath}");
        conn.Open();
        using var cmd = conn.CreateCommand();
        cmd.CommandText = """
            CREATE TABLE IF NOT EXISTS rules3 (
                executable TEXT NOT NULL, -- not unique: one program can have a night rule and a weekend rule
                display_name TEXT NOT NULL DEFAULT '',
                blocked INTEGER NOT NULL DEFAULT 1,
                allowed_from TEXT, allowed_until TEXT,
                active_days TEXT, blocked_until TEXT, until_at TEXT
            );
            CREATE TABLE IF NOT EXISTS block_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                executable TEXT NOT NULL,
                blocked_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS command_locks (
                executable TEXT PRIMARY KEY
            );
            """;
        cmd.ExecuteNonQuery();
        // Versions before 3.0 kept the rules in app_rules: carry them over once.
        using var move = conn.CreateCommand();
        move.CommandText = """
            INSERT INTO rules3 (executable, display_name, blocked, allowed_from, allowed_until, active_days, blocked_until)
                SELECT executable, display_name, blocked, allowed_from, allowed_until, active_days, blocked_until FROM app_rules;
            DROP TABLE app_rules;
            """;
        try { move.ExecuteNonQuery(); } catch (SqliteException) { /* no old table */ }
    }

    private List<AppRule> LoadRules()
    {
        var list = new List<AppRule>();
        using var conn = new SqliteConnection($"Data Source={_dbPath}");
        conn.Open();
        using var cmd = conn.CreateCommand();
        cmd.CommandText = "SELECT executable, display_name, blocked, allowed_from, allowed_until, active_days, blocked_until, until_at FROM rules3";
        using var r = cmd.ExecuteReader();
        while (r.Read())
            list.Add(new AppRule
            {
                Executable = r.GetString(0),
                DisplayName = r.GetString(1),
                Blocked = r.GetInt32(2) == 1,
                AllowedFrom = ParseTime(r.IsDBNull(3) ? null : r.GetString(3)),
                AllowedUntil = ParseTime(r.IsDBNull(4) ? null : r.GetString(4)),
                ActiveDays = ParseDays(r.IsDBNull(5) ? null : r.GetString(5)),
                BlockedUntil = r.IsDBNull(6) ? null
                    : DateTimeOffset.TryParse(r.GetString(6), out var bu) ? bu : null,
                Until = r.IsDBNull(7) ? null : DateTimeOffset.TryParse(r.GetString(7), out var ua) ? ua : null,
            });
        return list;
    }

    private HashSet<string> LoadCommandLocks()
    {
        var set = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        using var conn = new SqliteConnection($"Data Source={_dbPath}");
        conn.Open();
        using var cmd = conn.CreateCommand();
        cmd.CommandText = "SELECT executable FROM command_locks";
        using var r = cmd.ExecuteReader();
        while (r.Read()) set.Add(r.GetString(0));
        return set;
    }

    private void SaveCommandLocks()
    {
        using var conn = new SqliteConnection($"Data Source={_dbPath}");
        conn.Open();
        using var tx = conn.BeginTransaction();
        using var del = conn.CreateCommand();
        del.CommandText = "DELETE FROM command_locks";
        del.ExecuteNonQuery();
        foreach (var exe in _commandLocks)
        {
            using var cmd = conn.CreateCommand();
            cmd.CommandText = "INSERT INTO command_locks VALUES ($exe)";
            cmd.Parameters.AddWithValue("$exe", exe);
            cmd.ExecuteNonQuery();
        }
        tx.Commit();
    }

    private static TimeOnly? ParseTime(string? s)
        => TimeOnly.TryParse(s, out var t) ? t : null;

    // Stored as a comma list of ISO days ("1,2,3,4,5"); null = every day,
    // empty string = a present-but-empty days array (never active).
    private static HashSet<int>? ParseDays(string? s)
    {
        if (s is null) return null;
        var days = new HashSet<int>();
        foreach (var part in s.Split(',', StringSplitOptions.RemoveEmptyEntries))
            if (int.TryParse(part, out var iso) && iso is >= 1 and <= 7)
                days.Add(iso);
        return days;
    }

    private void Upsert(AppRule rule)
    {
        lock (_lock)
        {
            _rules.RemoveAll(r => string.Equals(r.Executable, rule.Executable, StringComparison.OrdinalIgnoreCase));
            _rules.Add(rule);
            SaveRules();
        }
    }

    private void SaveRules()
    {
        using var conn = new SqliteConnection($"Data Source={_dbPath}");
        conn.Open();
        using var tx = conn.BeginTransaction();
        using var del = conn.CreateCommand();
        del.CommandText = "DELETE FROM rules3";
        del.ExecuteNonQuery();
        foreach (var r in _rules)
        {
            using var cmd = conn.CreateCommand();
            cmd.CommandText = "INSERT INTO rules3 VALUES ($exe, $name, $blocked, $from, $until, $days, $blocked_until, $until_at)";
            cmd.Parameters.AddWithValue("$exe", r.Executable);
            cmd.Parameters.AddWithValue("$name", r.DisplayName);
            cmd.Parameters.AddWithValue("$blocked", r.Blocked ? 1 : 0);
            cmd.Parameters.AddWithValue("$from", (object?)r.AllowedFrom?.ToString("HH:mm") ?? DBNull.Value);
            cmd.Parameters.AddWithValue("$until", (object?)r.AllowedUntil?.ToString("HH:mm") ?? DBNull.Value);
            cmd.Parameters.AddWithValue("$days", r.ActiveDays is null
                ? DBNull.Value
                : string.Join(",", r.ActiveDays.OrderBy(d => d)));
            cmd.Parameters.AddWithValue("$blocked_until", r.BlockedUntil is null
                ? DBNull.Value
                : r.BlockedUntil.Value.ToString("o"));
            cmd.Parameters.AddWithValue("$until_at", (object?)r.Until?.ToString("o") ?? DBNull.Value);
            cmd.ExecuteNonQuery();
        }
        tx.Commit();
    }

    private void LogBlockEvent(string executable)
    {
        try
        {
            using var conn = new SqliteConnection($"Data Source={_dbPath}");
            conn.Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = "INSERT INTO block_events (executable, blocked_at) VALUES ($exe, $at)";
            cmd.Parameters.AddWithValue("$exe", executable);
            cmd.Parameters.AddWithValue("$at", DateTimeOffset.UtcNow.ToString("o"));
            cmd.ExecuteNonQuery();
            BlockedAttempt?.Invoke(executable.ToLowerInvariant());
        }
        catch (Exception ex) { _log.Error($"Block-event log failed: {ex.Message}"); }
    }

    /// <summary>
    /// NOT IMPLEMENTED ON PURPOSE. AppLocker / Software Restriction Policies
    /// write machine-wide policy and require local admin + an explicit opt-in
    /// by the device owner. Implement only behind a dedicated admin consent
    /// flow; until then the user-level watcher above is the enforcement path.
    /// </summary>
    public void ApplyAppLockerPolicy(IEnumerable<AppRule> rules)
        => throw new NotSupportedException(
            "AppLocker enforcement is admin-only and requires explicit opt-in. " +
            "Use the user-level process watcher (default) instead.");

    public void Dispose() => _timer.Dispose();
}
