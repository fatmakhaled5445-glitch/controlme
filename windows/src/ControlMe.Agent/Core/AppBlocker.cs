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
            var existing = _rules.FirstOrDefault(r =>
                string.Equals(r.Executable, exe, StringComparison.OrdinalIgnoreCase));
            if (existing is { Blocked: true, BlockedUntil: null }) return null;
            var until = DateTimeOffset.UtcNow + duration;
            if (existing?.BlockedUntil is { } prev && prev > until) until = prev;
            _rules.RemoveAll(r =>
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
            }).ToList();
            // TEMP_LOCK is a command, not a backend rule: a rule sync must
            // not silently cancel an unexpired temp lock. It survives
            // unless the backend now has a permanent/scheduled block for
            // the same app, which dominates it anyway.
            var now = DateTimeOffset.UtcNow;
            foreach (var temp in _rules.Where(r =>
                         r.BlockedUntil is { } u && u > now).ToList())
            {
                var covered = synced.Any(r => r.Blocked &&
                    string.Equals(r.Executable, temp.Executable,
                        StringComparison.OrdinalIgnoreCase));
                if (covered) continue;
                synced.RemoveAll(r => string.Equals(r.Executable, temp.Executable,
                    StringComparison.OrdinalIgnoreCase));
                synced.Add(temp);
            }
            _rules = synced;
            SaveRules();
        }
        _log.Info($"Synced {_rules.Count} app rules from backend.");
    }

    public bool IsBlocked(string executable)
    {
        var exe = Normalise(executable);
        lock (_lock)
            return _commandLocks.Contains(exe) ||
                _rules.Any(r => r.IsActiveNow &&
                    string.Equals(r.Executable, exe, StringComparison.OrdinalIgnoreCase));
    }

    private void EnforceOnce()
    {
        lock (_lock)
        {
            // Auto-unlock expired TEMP_LOCKs (also after a restart that
            // spanned the expiry: the persisted BlockedUntil is past).
            var now = DateTimeOffset.UtcNow;
            var expired = _rules.Where(r => r.BlockedUntil is { } u && u <= now).ToList();
            if (expired.Count > 0)
            {
                foreach (var r in expired)
                    _log.Info($"TEMP_LOCK expired, auto-unlocked: {r.Executable}");
                _rules.RemoveAll(r => expired.Contains(r));
                SaveRules();
            }
        }
        List<AppRule> active;
        HashSet<string> commandLocked;
        lock (_lock)
        {
            active = _rules.Where(r => r.IsActiveNow).ToList();
            commandLocked = new HashSet<string>(_commandLocks, StringComparer.OrdinalIgnoreCase);
        }
        if (active.Count == 0 && commandLocked.Count == 0) return;

        foreach (var process in Process.GetProcesses())
        {
            string name;
            try { name = process.ProcessName + ".exe"; }
            catch { continue; }
            var rule = active.FirstOrDefault(r =>
                string.Equals(r.Executable, name, StringComparison.OrdinalIgnoreCase));
            var lockedByCommand = commandLocked.Contains(Normalise(name));
            if (rule is null && !lockedByCommand) continue;
            try
            {
                process.Kill(entireProcessTree: true);
                _log.Warn(rule is not null
                    ? $"Blocked launch: killed {name} (rule: {rule.DisplayName})."
                    : $"Blocked launch: killed {name} (LOCK_APP command lock).");
                LogBlockEvent(name);
            }
            catch (Exception ex)
            {
                _log.Error($"Could not kill {name}: {ex.Message} (may need admin).");
            }
        }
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
            CREATE TABLE IF NOT EXISTS app_rules (
                executable TEXT PRIMARY KEY,
                display_name TEXT NOT NULL DEFAULT '',
                blocked INTEGER NOT NULL DEFAULT 1,
                allowed_from TEXT, allowed_until TEXT,
                active_days TEXT, blocked_until TEXT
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
        // Migration for rules.db files created before active_days existed.
        using var cols = conn.CreateCommand();
        cols.CommandText = "SELECT COUNT(*) FROM pragma_table_info('app_rules') WHERE name = 'active_days'";
        if (Convert.ToInt64(cols.ExecuteScalar()) == 0)
        {
            using var alter = conn.CreateCommand();
            alter.CommandText = "ALTER TABLE app_rules ADD COLUMN active_days TEXT";
            alter.ExecuteNonQuery();
        }
        // Migration for rules.db files created before blocked_until existed.
        using var cols2 = conn.CreateCommand();
        cols2.CommandText = "SELECT COUNT(*) FROM pragma_table_info('app_rules') WHERE name = 'blocked_until'";
        if (Convert.ToInt64(cols2.ExecuteScalar()) == 0)
        {
            using var alter = conn.CreateCommand();
            alter.CommandText = "ALTER TABLE app_rules ADD COLUMN blocked_until TEXT";
            alter.ExecuteNonQuery();
        }
    }

    private List<AppRule> LoadRules()
    {
        var list = new List<AppRule>();
        using var conn = new SqliteConnection($"Data Source={_dbPath}");
        conn.Open();
        using var cmd = conn.CreateCommand();
        cmd.CommandText = "SELECT executable, display_name, blocked, allowed_from, allowed_until, active_days, blocked_until FROM app_rules";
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
        del.CommandText = "DELETE FROM app_rules";
        del.ExecuteNonQuery();
        foreach (var r in _rules)
        {
            using var cmd = conn.CreateCommand();
            cmd.CommandText = "INSERT INTO app_rules VALUES ($exe, $name, $blocked, $from, $until, $days, $blocked_until)";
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
