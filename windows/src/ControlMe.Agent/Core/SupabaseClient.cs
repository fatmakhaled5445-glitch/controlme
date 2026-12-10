using System;
using System.Collections.Generic;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace ControlMe.Agent.Core;

/// <summary>
/// Minimal Supabase REST client (PostgREST). No SDK dependency: the agent
/// polls `commands` for this device and PATCHes status transitions back.
/// Credentials come from AgentConfig (appsettings.json / env) — never
/// hardcoded. Realtime (websocket) replaces polling in a later milestone;
/// polling is the honest MVP transport.
/// </summary>
public sealed class SupabaseClient : IDisposable
{
    private readonly HttpClient _http;
    private readonly AgentConfig _config;
    private readonly AgentLogger _log;
    private readonly JsonSerializerOptions _json = new() { PropertyNameCaseInsensitive = true };

    public bool IsConfigured => _config.SupabaseUrl.Length > 0 && _config.SupabaseAnonKey.Length > 0
                                && _config.DeviceId.Length > 0;

    public SupabaseClient(AgentConfig config, AgentLogger log)
    {
        _config = config;
        _log = log;
        _http = new HttpClient { Timeout = TimeSpan.FromSeconds(15) };
        if (config.SupabaseUrl.Length > 0)
            _http.BaseAddress = new Uri(config.SupabaseUrl.TrimEnd('/') + "/rest/v1/");
        _http.DefaultRequestHeaders.Add("apikey", config.SupabaseAnonKey);
        _http.DefaultRequestHeaders.Authorization =
            new AuthenticationHeaderValue("Bearer", config.SupabaseAnonKey);
    }

    /// <summary>Fetch pending commands for this device, oldest first.</summary>
    public async Task<List<Command>> FetchPendingCommandsAsync(CancellationToken ct = default)
    {
        if (!IsConfigured) return new();
        try
        {
            var url = $"commands?device_id=eq.{Uri.EscapeDataString(_config.DeviceId)}" +
                      "&status=eq.pending&order=created_at.asc&limit=20";
            var list = await _http.GetFromJsonAsync<List<Command>>(url, _json, ct);
            return list ?? new();
        }
        catch (Exception ex)
        {
            _log.Error($"Command poll failed: {ex.Message}");
            return new();
        }
    }

    /// <summary>Report a status transition. Returns false on network error
    /// (caller retries); the backend is the source of truth.</summary>
    public async Task<bool> AckCommandAsync(Guid commandId, CommandStatus status,
        string? message = null, Dictionary<string, object>? result = null,
        CancellationToken ct = default)
    {
        if (!IsConfigured) return false;
        try
        {
            var body = new Dictionary<string, object>
            {
                ["status"] = status.ToString().ToLowerInvariant(),
                ["updated_at"] = DateTimeOffset.UtcNow,
            };
            // Schema has `result` (jsonb) and `error` (text) — there is no
            // result_message column; sending one made every ack fail.
            if (status is CommandStatus.Failed or CommandStatus.Expired)
            {
                if (message is not null) body["error"] = message;
                if (result is not null) body["result"] = result;
            }
            else if (message is not null || result is not null)
            {
                var merged = result is null
                    ? new Dictionary<string, object>()
                    : new Dictionary<string, object>(result);
                if (message is not null) merged["message"] = message;
                body["result"] = merged;
            }
            var resp = await _http.PatchAsJsonAsync(
                $"commands?id=eq.{commandId}", body, ct);
            if (!resp.IsSuccessStatusCode)
                _log.Error($"Ack {commandId} -> {status} failed: {(int)resp.StatusCode}");
            return resp.IsSuccessStatusCode;
        }
        catch (Exception ex)
        {
            _log.Error($"Ack {commandId} failed: {ex.Message}");
            return false;
        }
    }

    /// <summary>Heartbeat: update last_seen_at so the dashboard shows the
    /// device online. Only called after a successful poll.</summary>
    public async Task HeartbeatAsync(CancellationToken ct = default)
    {
        if (!IsConfigured) return;
        try
        {
            var body = new { status = "online", last_seen_at = DateTimeOffset.UtcNow };
            await _http.PatchAsJsonAsync(
                $"devices?id=eq.{Uri.EscapeDataString(_config.DeviceId)}", body, ct);
        }
        catch (Exception ex)
        {
            _log.Error($"Heartbeat failed: {ex.Message}");
        }
    }

    /// <summary>Fetch the current app rules for this device.</summary>
    public async Task<List<AppRule>> FetchAppRulesAsync(CancellationToken ct = default)
    {
        if (!IsConfigured) return new();
        try
        {
            var url = $"app_rules?device_id=eq.{Uri.EscapeDataString(_config.DeviceId)}&select=*";
            var list = await _http.GetFromJsonAsync<List<AppRule>>(url, _json, ct);
            return list ?? new();
        }
        catch (Exception ex)
        {
            _log.Error($"App-rule fetch failed: {ex.Message}");
            return new();
        }
    }

    public void Dispose() => _http.Dispose();
}

/// <summary>Thread-safe in-memory log with an event the UI subscribes to.</summary>
public sealed class AgentLogger
{
    public event Action<string>? LineLogged;
    public void Info(string msg) => Write("INFO", msg);
    public void Warn(string msg) => Write("WARN", msg);
    public void Error(string msg) => Write("ERROR", msg);
    private void Write(string level, string msg)
    {
        var line = $"[{DateTime.Now:HH:mm:ss}] {level} {msg}";
        Console.WriteLine(line);
        LineLogged?.Invoke(line);
    }
}
