using System;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;
using ControlMe.Agent.Core;

namespace ControlMe.Agent.Services;

public enum AgentStatus { Starting, Connected, Offline, Error, AuthRejected }

/// <summary>
/// Background loop: poll Supabase for pending commands, ack each status
/// transition (Pending → Delivered → Executing → Success/Failed), sync app
/// rules, and send a heartbeat. Runs independently of the UI window.
/// </summary>
public sealed class AgentService : IDisposable
{
    private readonly SupabaseClient _supabase;
    private readonly CommandExecutor _executor;
    private readonly AppBlocker _blocker;
    private readonly CommandOutcomeStore _outcomes = new();
    private readonly AgentLogger _log;
    private readonly AgentConfig _config;
    private readonly UsageTracker _usage;
    // App icons already uploaded this run (cosmetic; avoids re-sending every cycle).
    private readonly HashSet<string> _iconsSent = new(StringComparer.OrdinalIgnoreCase);
    private CancellationTokenSource? _cts;
    private Task? _loop;
    private CancellationTokenSource? _captureCts;
    private Task? _captureLoop;

    // Set within a cycle if any authenticated call came back 401, and the
    // number of consecutive such cycles — used to back the poll off (so a
    // dead/foreign token does not create an uncontrolled 401 request loop)
    // and to drive the AuthRejected status.
    private volatile bool _sawAuthReject;
    private int _authRejectStreak;

    // Commands are asked for often; rules, the "online" stamp and usage
    // change slowly. Sending all four every 5 s was about 40,000 server
    // calls a day from one laptop (measured 2026-12-22).
    private const int MinPollSeconds = 20;
    private static readonly TimeSpan SlowInterval = TimeSpan.FromSeconds(75);
    private static readonly TimeSpan UsageInterval = TimeSpan.FromMinutes(5);
    private long _lastRules, _lastHeartbeat, _lastUsage; // TickCount64; 0 = never
    private int PollSeconds => Math.Max(MinPollSeconds, _config.PollIntervalSeconds);
    private static bool Due(long last, TimeSpan every)
        => last == 0 || Environment.TickCount64 - last >= (long)every.TotalMilliseconds;

    public event Action<AgentStatus>? StatusChanged;

    /// <summary>Raised once per cycle in which the backend rejected this
    /// device's token (401). The UI uses it to show a re-pair path.</summary>
    public event Action? DeviceTokenRejected;

    /// Fired after a command actually executed on this device (for the
    /// owner's transparency log in the status window).
    public event Action<string, bool>? CommandExecuted;
    public AgentStatus Status { get; private set; } = AgentStatus.Starting;

    /// <summary>When the backend last confirmed a heartbeat ({ok:true}).
    /// Null until the first confirmed heartbeat. Used by the Diagnostics
    /// screen — never set merely because a request was sent.</summary>
    public DateTimeOffset? LastHeartbeatOkAt { get; private set; }

    /// <summary>When the last fully-healthy sync cycle completed (rules +
    /// commands + heartbeat all confirmed by the backend).</summary>
    public DateTimeOffset? LastSyncOkAt { get; private set; }

    /// <summary>Commands the backend returned as still actionable on the
    /// most recent successful poll (pending/delivered/executing). -1 means
    /// no successful poll yet this run.</summary>
    public int LastPendingCommandCount { get; private set; } = -1;

    /// <summary>Run one real heartbeat on demand and report the backend's
    /// actual answer. True only on an explicit {ok:true} — a sent request
    /// that was rejected or lost returns false.</summary>
    public async Task<bool> TestConnectionAsync(CancellationToken ct = default)
    {
        if (!_supabase.IsConfigured) return false;
        _sawAuthReject = false;
        var ok = await _supabase.HeartbeatAsync(ct);
        if (ok) LastHeartbeatOkAt = DateTimeOffset.Now;
        else if (_sawAuthReject) DeviceTokenRejected?.Invoke();
        return ok;
    }

    public AgentService(SupabaseClient supabase, CommandExecutor executor,
        AppBlocker blocker, AgentLogger log, AgentConfig config, UsageTracker usage)
    {
        _supabase = supabase;
        _executor = executor;
        _blocker = blocker;
        _log = log;
        _config = config;
        _usage = usage;
        _supabase.DeviceTokenRejected += () => _sawAuthReject = true;
    }

    /// <summary>The usage tracker, so the status window can show the same
    /// analytics the dashboard does.</summary>
    public UsageTracker Usage => _usage;

    /// <summary>True while a screen-share session is running.</summary>
    public bool IsScreenSharing => _executor.IsScreenSharing;

    /// <summary>True while remote mouse/keyboard input is permitted for the
    /// live session (device-side consent).</summary>
    public bool IsRemoteInputOn => _executor.RemoteInputConsentEnabled;

    /// <summary>The app rules currently enforced on this device (source of
    /// truth is the dashboard; this is the synced local copy). Used by the
    /// Focus and Applications sections.</summary>
    public IReadOnlyList<AppRule> Rules => _blocker.Rules;

    /// <summary>Whether a given executable (e.g. "chrome.exe") is blocked
    /// right now by the synced rules.</summary>
    public bool IsAppBlocked(string executable) => _blocker.IsBlocked(executable);

    public Task StartAsync()
    {
        _cts = new CancellationTokenSource();
        _loop = RunLoopAsync(_cts.Token);
        return Task.CompletedTask;
    }

    private async Task RunLoopAsync(CancellationToken ct)
    {
        _log.Info($"Agent started on {_config.DeviceName} (poll every {PollSeconds}s).");
        var warnedNotLinked = false;
        while (!ct.IsCancellationRequested)
        {
            if (!_supabase.IsConfigured)
            {
                // Not linked yet: name the exact gap once, show Offline,
                // and keep waiting — pasting the device token in the
                // status window (or fixing appsettings.json) takes
                // effect without a restart.
                if (!warnedNotLinked)
                {
                    foreach (var problem in _config.ConfigProblems())
                        _log.Warn($"Agent is not linked: {problem}. Fix appsettings.json next to the agent (see appsettings.example.json).");
                    if (!DeviceTokenStore.HasToken)
                        _log.Warn("Agent is not linked: no device token saved. Create one in the Dashboard (device card → create token) and paste it in this window.");
                    warnedNotLinked = true;
                }
                SetStatus(AgentStatus.Offline);
                try { await Task.Delay(TimeSpan.FromSeconds(_config.PollIntervalSeconds), ct); }
                catch (TaskCanceledException) { break; }
                continue;
            }
            warnedNotLinked = false;
            _sawAuthReject = false;
            try
            {
                // Connected means the backend actually accepted this
                // cycle's poll and heartbeat — not merely that no
                // exception escaped. A poll returning [] under RLS used
                // to show Connected while nothing could ever land.
                var healthy = await SyncOnceAsync(ct, full: false);
                if (_sawAuthReject)
                    SetStatus(AgentStatus.AuthRejected);
                else
                    SetStatus(healthy ? AgentStatus.Connected : AgentStatus.Error);
            }
            catch (Exception ex)
            {
                _log.Error($"Sync cycle failed: {ex.Message}");
                SetStatus(_sawAuthReject ? AgentStatus.AuthRejected : AgentStatus.Error);
            }

            // Pace the next cycle. A rejected token (401) would otherwise
            // make every cycle fail the same way forever, so back off
            // exponentially (up to 5 min) and tell the UI once per cycle
            // that the link needs re-pairing. Any good cycle resets this.
            int delaySeconds;
            if (_sawAuthReject)
            {
                _authRejectStreak = Math.Min(_authRejectStreak + 1, 5);
                DeviceTokenRejected?.Invoke();
                delaySeconds = Math.Min(
                    PollSeconds * (1 << _authRejectStreak), 300);
            }
            else
            {
                _authRejectStreak = 0;
                // While the screen is shared, poll fast so REMOTE_INPUT
                // lands in ~1s instead of waiting out the normal cycle.
                delaySeconds = _executor.IsScreenSharing ? 1 : PollSeconds;
            }
            try { await Task.Delay(TimeSpan.FromSeconds(delaySeconds), ct); }
            catch (TaskCanceledException) { break; }
        }
    }

    /// <summary>One full sync cycle; also callable from the UI ("Sync
    /// now"). Returns true only when the backend accepted the cycle
    /// (rules fetched, commands fetched, heartbeat row landed), which is
    /// what the Connected status now means.</summary>
    public async Task<bool> SyncOnceAsync(CancellationToken ct = default, bool full = true)
    {
        var healthy = true;
        if (full) _lastRules = _lastHeartbeat = _lastUsage = 0;

        // 1. App rules (backend is source of truth; local SQLite keeps
        // enforcing offline). A failed fetch (null) keeps the local set;
        // a successful empty fetch replaces it, so deleting the last
        // rule in the dashboard really unblocks the app here.
        if (Due(_lastRules, SlowInterval))
        {
            var rules = await _supabase.FetchAppRulesAsync(ct);
            if (rules is null) healthy = false;
            else
            {
                _blocker.SyncRules(rules);
                _lastRules = Environment.TickCount64;
            }
        }

        // 2. Actionable commands, oldest first.
        var commands = await _supabase.FetchActionableCommandsAsync(ct);
        if (commands is null) healthy = false;
        else
        {
            LastPendingCommandCount = commands.Count;
            // A command may have changed the rules: read them next cycle.
            if (commands.Count > 0) _lastRules = 0;
            foreach (var cmd in commands)
            {
                if (ct.IsCancellationRequested) break;
                // Idempotency first: an outcome stored by an earlier
                // cycle means this command already executed (in time)
                // and only its terminal ack was lost — re-ack the real
                // outcome, never re-execute, and do not let a since-
                // passed expires_at rewrite it as expired.
                if (_outcomes.Get(cmd.Id) is { } prior)
                {
                    var reAcked = await _supabase.AckCommandAsync(cmd.Id,
                        prior.Status, prior.Message, prior.Result, ct);
                    if (reAcked) _outcomes.Remove(cmd.Id);
                    else healthy = false;
                    continue;
                }
                if (cmd.IsExpired)
                {
                    await _supabase.AckCommandAsync(cmd.Id, CommandStatus.Expired, "Command expired before execution.", ct: ct);
                    continue;
                }
                if (cmd.Status == CommandStatus.Pending)
                {
                    // Do not execute a command whose Delivered ack did
                    // not land: the backend would keep it pending and
                    // every poll would execute it again, unreported.
                    // Next cycle retries from a clean state.
                    var delivered = await _supabase.AckCommandAsync(
                        cmd.Id, CommandStatus.Delivered, ct: ct);
                    if (!delivered)
                    {
                        _log.Warn($"Skipping {cmd.Type} ({cmd.Id}): Delivered ack did not land; will retry next cycle.");
                        healthy = false;
                        continue;
                    }
                }
                else
                {
                    // Delivered/Executing from a run that stopped before
                    // finishing, with no stored outcome: it never
                    // completed, so run it now (commands are idempotent
                    // by design).
                    _log.Info($"Resuming {cmd.Type} ({cmd.Id}) left {cmd.StatusRaw} by a previous run.");
                }
                await _supabase.AckCommandAsync(cmd.Id, CommandStatus.Executing, ct: ct);
                var result = await _executor.ExecuteAsync(cmd);
                CommandExecuted?.Invoke(cmd.Type.ToString(), result.Ok);
                var finalStatus = result.Ok ? CommandStatus.Success : CommandStatus.Failed;
                // Persist the outcome before the terminal ack, so a lost
                // ack or a crash here cannot cause a re-execution.
                _outcomes.Put(cmd.Id, finalStatus, result.Message, result.Data);
                var acked = await _supabase.AckCommandAsync(cmd.Id,
                    finalStatus, result.Message, result.Data, ct);
                if (acked) _outcomes.Remove(cmd.Id);
                else healthy = false;
            }
        }

        // 3. Usage: upload today's numbers every few minutes, and finalize the
        // previous days once (the phone does the same, so a day that
        // ended while offline is not lost). Best-effort: a failed upload
        // never fails the cycle.
        _usage.Flush(); // persist locally each cycle: a kill must not roll back today's numbers
        if (Due(_lastUsage, UsageInterval))
        {
            var today = _usage.TodayPayload();
            if (today is null || await _supabase.UploadUsageAsync(today, ct))
                _lastUsage = Environment.TickCount64;
            foreach (var day in _usage.PendingFinalPayloads())
            {
                if (await _supabase.UploadUsageAsync(day, ct) &&
                    day is Dictionary<string, object> dd && dd.TryGetValue("day", out var dk))
                    _usage.MarkFinalized((string)dk);
            }

            // 3b. App icons (cosmetic): send the real icon for programs we haven't
            // sent this run, so the analytics show it instead of a letter. Best
            // effort — never fails the cycle, bounded per cycle to save bandwidth.
            try
            {
                var toSend = new List<(string Key, string Png)>();
                var marked = new List<string>();
                foreach (var (key, path) in _usage.TodayAppPaths())
                {
                    if (_iconsSent.Contains(key)) continue;
                    marked.Add(key);
                    var png = WinAppIcons.PngFor(path);
                    if (png is not null) toSend.Add((key, png));
                    if (marked.Count >= 25) break;      // cap per cycle
                }
                if (toSend.Count > 0 && await _supabase.UploadIconsAsync(toSend, ct))
                    foreach (var k in marked) _iconsSent.Add(k);
            }
            catch { /* cosmetic; ignore */ }
        }

        // 4. Heartbeat so the dashboard shows last_seen_at. A heartbeat
        // that updated no row means the backend does not recognise this
        // agent — Connected would be a lie.
        if (Due(_lastHeartbeat, SlowInterval))
        {
            if (!await _supabase.HeartbeatAsync(ct)) healthy = false;
            else
            {
                LastHeartbeatOkAt = DateTimeOffset.Now;
                _lastHeartbeat = Environment.TickCount64;
            }
        }

        // 5. While sharing, keep the consented session alive (and the
        // remote-control flag in sync) so a reconnect re-opens it, and make
        // sure the capture loop is running.
        if (_executor.IsScreenSharing)
        {
            await _supabase.SetScreenConsentAsync(true, _executor.RemoteInputConsentEnabled, ct);
            StartCaptureLoop();
        }

        if (healthy) LastSyncOkAt = DateTimeOffset.Now;
        return healthy;
    }

    public void SetScreenShareConsent(bool allowed)
    {
        _executor.ScreenShareConsentEnabled = allowed;
        if (allowed)
        {
            _executor.StartScreenShareLocal();
            StartCaptureLoop();
            // Tell the backend this device consents; the owner's dashboard
            // can view once this lands. Best-effort — re-asserted each cycle.
            _ = _supabase.SetScreenConsentAsync(true, _executor.RemoteInputConsentEnabled);
        }
        else
        {
            _executor.StopScreenShareIfActive();
            StopCaptureLoop();
            _ = _supabase.SetScreenConsentAsync(false, false);
        }
    }

    public void SetRemoteInputConsent(bool allowed)
    {
        _executor.RemoteInputConsentEnabled = allowed;
        // Revoking remote control does NOT stop screen viewing — it only
        // disables input for the live session.
        _executor.SetInputAllowed(allowed);
        if (_executor.IsScreenSharing)
            _ = _supabase.SetScreenConsentAsync(true, allowed);
    }

    /// <summary>While a session is active, capture the screen and upload the
    /// latest frame about once a second. This is screenshot streaming, not
    /// smooth video.</summary>
    private void StartCaptureLoop()
    {
        if (_captureLoop is { IsCompleted: false }) return;
        _captureCts = new CancellationTokenSource();
        var ct = _captureCts.Token;
        _captureLoop = Task.Run(async () =>
        {
            while (!ct.IsCancellationRequested && _executor.IsScreenSharing)
            {
                try
                {
                    var frame = _executor.CaptureScreenFrame();
                    if (frame is not null) await _supabase.UploadScreenFrameAsync(frame, ct);
                }
                catch (Exception ex) { _log.Error($"Capture tick failed: {ex.Message}"); }
                try { await Task.Delay(TimeSpan.FromMilliseconds(1200), ct); }
                catch (TaskCanceledException) { break; }
            }
        }, ct);
    }

    private void StopCaptureLoop()
    {
        _captureCts?.Cancel();
        _captureCts = null;
    }

    public void Unlink()
    {
        DeviceTokenStore.Clear();
        _cts?.Cancel();
        _blocker.ClearAll();
        _log.Info("Unlinked: device token removed from this device. " +
                  "Revoke it in the Dashboard too, so a copy cannot be reused.");
    }

    /// <summary>Clear a rejected token to re-pair, WITHOUT stopping the
    /// background loop (unlike Unlink). The loop keeps running: with no
    /// token it idles Offline, and the moment pairing saves a fresh token
    /// the next cycle links again — no app restart needed.</summary>
    public void BeginRepair()
    {
        DeviceTokenStore.Clear();
        _authRejectStreak = 0;
        LastHeartbeatOkAt = null;
        _log.Info("Re-pairing: cleared the rejected token. The agent will link " +
                  "again automatically once a new pairing is approved.");
    }

    private void SetStatus(AgentStatus status)
    {
        Status = status;
        StatusChanged?.Invoke(status);
    }

    public void Dispose()
    {
        _captureCts?.Cancel();
        _cts?.Cancel();
        _cts?.Dispose();
        _blocker.Dispose();
        _supabase.Dispose();
    }
}
