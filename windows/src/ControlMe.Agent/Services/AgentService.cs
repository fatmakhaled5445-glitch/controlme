using System;
using System.Threading;
using System.Threading.Tasks;
using ControlMe.Agent.Core;

namespace ControlMe.Agent.Services;

public enum AgentStatus { Starting, Connected, Offline, Error }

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
    private readonly AgentLogger _log;
    private readonly AgentConfig _config;
    private CancellationTokenSource? _cts;
    private Task? _loop;

    public event Action<AgentStatus>? StatusChanged;
    public AgentStatus Status { get; private set; } = AgentStatus.Starting;

    public AgentService(SupabaseClient supabase, CommandExecutor executor,
        AppBlocker blocker, AgentLogger log, AgentConfig config)
    {
        _supabase = supabase;
        _executor = executor;
        _blocker = blocker;
        _log = log;
        _config = config;
    }

    public Task StartAsync()
    {
        _cts = new CancellationTokenSource();
        _loop = RunLoopAsync(_cts.Token);
        return Task.CompletedTask;
    }

    private async Task RunLoopAsync(CancellationToken ct)
    {
        if (!_supabase.IsConfigured)
        {
            _log.Warn("Agent is not linked: fill in appsettings.json (see appsettings.example.json) or scan the QR code in the dashboard.");
            SetStatus(AgentStatus.Offline);
            return;
        }

        _log.Info($"Agent started on {_config.DeviceName} (poll every {_config.PollIntervalSeconds}s).");
        while (!ct.IsCancellationRequested)
        {
            try
            {
                await SyncOnceAsync(ct);
                SetStatus(AgentStatus.Connected);
            }
            catch (Exception ex)
            {
                _log.Error($"Sync cycle failed: {ex.Message}");
                SetStatus(AgentStatus.Error);
            }
            try { await Task.Delay(TimeSpan.FromSeconds(_config.PollIntervalSeconds), ct); }
            catch (TaskCanceledException) { break; }
        }
    }

    /// <summary>One full sync cycle; also callable from the UI ("Sync now").</summary>
    public async Task SyncOnceAsync(CancellationToken ct = default)
    {
        // 1. App rules (backend is source of truth; local SQLite keeps enforcing offline).
        var rules = await _supabase.FetchAppRulesAsync(ct);
        if (rules.Count > 0) _blocker.SyncRules(rules);

        // 2. Pending commands, oldest first.
        var commands = await _supabase.FetchPendingCommandsAsync(ct);
        foreach (var cmd in commands)
        {
            if (ct.IsCancellationRequested) break;
            if (cmd.IsExpired)
            {
                await _supabase.AckCommandAsync(cmd.Id, CommandStatus.Expired, "Command expired before execution.", ct: ct);
                continue;
            }
            await _supabase.AckCommandAsync(cmd.Id, CommandStatus.Delivered, ct: ct);
            await _supabase.AckCommandAsync(cmd.Id, CommandStatus.Executing, ct: ct);
            var result = await _executor.ExecuteAsync(cmd);
            await _supabase.AckCommandAsync(cmd.Id,
                result.Ok ? CommandStatus.Success : CommandStatus.Failed,
                result.Message, result.Data, ct);
        }

        // 3. Heartbeat so the dashboard shows last_seen_at.
        await _supabase.HeartbeatAsync(ct);
    }

    public void SetScreenShareConsent(bool allowed)
    {
        _executor.ScreenShareConsentEnabled = allowed;
        if (!allowed) _executor.StopScreenShareIfActive();
    }

    public void SetRemoteInputConsent(bool allowed)
    {
        _executor.RemoteInputConsentEnabled = allowed;
        if (!allowed) _executor.StopScreenShareIfActive();
    }

    public void Unlink()
    {
        _cts?.Cancel();
        _log.Info("Unlinked. Remove appsettings.json / clear CONTROLME_DEVICE_ID to re-link.");
    }

    private void SetStatus(AgentStatus status)
    {
        Status = status;
        StatusChanged?.Invoke(status);
    }

    public void Dispose()
    {
        _cts?.Cancel();
        _cts?.Dispose();
        _blocker.Dispose();
        _supabase.Dispose();
    }
}
