using System;
using System.Collections.Generic;
using System.Linq;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace ControlMe.Agent.Core;

/// <summary>
/// ControlMe backend client via the command-engine Edge Function.
///
/// Option B authentication: this device holds only its own device token
/// (cm_live_…, pasted once into the status window, DPAPI-encrypted at
/// rest — see DeviceTokenStore). It never holds the owner's credentials
/// and never talks to PostgREST tables directly: poll, ack, heartbeat
/// and rules all go through command-engine, which verifies the token
/// belongs to this device and acts with the service role behind RLS.
/// The anon key is sent as the Supabase gateway `apikey` header only.
///
/// Honest-status rules carried over from the PostgREST era: a poll that
/// fails returns null (never mistaken for "no commands"), and an ack /
/// heartbeat counts only when the function confirms the row changed —
/// a 401 (revoked/unknown token) is logged as such, never swallowed.
/// </summary>
public sealed class SupabaseClient : IDisposable
{
    /// <summary>Real version of this build ("windows-0.3.3"), read from the
    /// assembly so the dashboard never shows a stale hardcoded number.</summary>
    public static readonly string AgentVersion = "windows-" + (
        System.Reflection.Assembly.GetExecutingAssembly()
            .GetCustomAttributes(typeof(System.Reflection.AssemblyInformationalVersionAttribute), false)
            .OfType<System.Reflection.AssemblyInformationalVersionAttribute>()
            .Select(a => a.InformationalVersion.Split('+')[0])
            .FirstOrDefault() ?? "unknown");

    private readonly HttpClient _http;
    private readonly AgentConfig _config;
    private readonly AgentLogger _log;
    private readonly JsonSerializerOptions _json = new() { PropertyNameCaseInsensitive = true };

    /// <summary>Raised whenever the backend rejects this device's token
    /// with 401 on an authenticated call. A saved token that the backend
    /// does not recognise (revoked, or issued by a different/again-linked
    /// project) would otherwise make every cycle fail silently forever;
    /// AgentService listens to back off and surface a re-pair path instead
    /// of hammering the endpoint. Carries no token or secret.</summary>
    public event Action? DeviceTokenRejected;

    /// <summary>The backend host this app is linked to (e.g.
    /// "abc.supabase.co"), for the Diagnostics screen. No secret — just the
    /// hostname, so the owner can see which project the agent is talking to
    /// (the 401 cause is usually a token from a different project).</summary>
    public string BackendHost => _http.BaseAddress?.Host ?? "—";

    /// <summary>Linked = server config present AND a device token saved.</summary>
    public bool IsConfigured =>
        _config.ConfigProblems().Count == 0 && DeviceTokenStore.HasToken;

    public SupabaseClient(AgentConfig config, AgentLogger log)
    {
        _config = config;
        _log = log;
        _http = new HttpClient(new TellsTime()) { Timeout = TimeSpan.FromSeconds(15) };
        if (config.SupabaseUrl.Length > 0)
            _http.BaseAddress = new Uri(
                config.SupabaseUrl.TrimEnd('/') + "/functions/v1/command-engine/");
        if (config.SupabaseAnonKey.Length > 0)
            _http.DefaultRequestHeaders.Add("apikey", config.SupabaseAnonKey);
    }

    /// <summary>Every answer of our server carries the right time.</summary>
    private sealed class TellsTime : DelegatingHandler
    {
        public TellsTime() : base(new HttpClientHandler()) { }
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage req, CancellationToken ct)
        {
            var resp = await base.SendAsync(req, ct);
            if (resp.Headers.Date is { } at) Wall.Learn(at);
            return resp;
        }
    }

    private HttpRequestMessage NewRequest(HttpMethod method, string path, object? body = null)
    {
        var req = new HttpRequestMessage(method, path);
        // Read the token per request: pasting it in the status window
        // takes effect on the next cycle, no restart needed.
        var token = DeviceTokenStore.Load();
        if (token is not null)
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        if (body is not null)
            req.Content = JsonContent.Create(body);
        return req;
    }

    private async Task<JsonElement?> SendJsonAsync(HttpRequestMessage req, string what,
        CancellationToken ct)
    {
        using var resp = await _http.SendAsync(req, ct);
        if (resp.StatusCode == System.Net.HttpStatusCode.Unauthorized)
        {
            _log.Error($"{what}: device token rejected (401) — it was revoked, or " +
                       "it belongs to a different backend than this app is linked to. " +
                       "Re-pair this device from the Dashboard.");
            DeviceTokenRejected?.Invoke();
            return null;
        }
        if (!resp.IsSuccessStatusCode)
        {
            _log.Error($"{what} failed: {(int)resp.StatusCode}");
            return null;
        }
        return await resp.Content.ReadFromJsonAsync<JsonElement>(_json, ct);
    }

    /// <summary>Fetch commands this device still has to act on, oldest
    /// first: pending, plus delivered/executing left behind by a previous
    /// run that stopped before the terminal ack. Returns null when the
    /// fetch itself failed, so "backend unreachable / token rejected" is
    /// never mistaken for "no commands".</summary>
    public async Task<List<Command>?> FetchActionableCommandsAsync(CancellationToken ct = default)
    {
        if (!IsConfigured) return null;
        try
        {
            using var req = NewRequest(HttpMethod.Get,
                "commands?status=pending,delivered,executing");
            var doc = await SendJsonAsync(req, "Command poll", ct);
            if (doc is null) return null;
            if (!doc.Value.TryGetProperty("commands", out var arr)) return new();
            return arr.Deserialize<List<Command>>(_json) ?? new();
        }
        catch (Exception ex)
        {
            _log.Error($"Command poll failed: {ex.Message}");
            return null;
        }
    }

    /// <summary>Report a status transition through the engine. Returns
    /// true only when the function confirms the transition was applied
    /// (200). A 409 means the engine rejected the transition (e.g. the
    /// command already reached a terminal state) — logged, not hidden.</summary>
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
            };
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
            using var req = NewRequest(HttpMethod.Post, $"commands/{commandId}/ack", body);
            using var resp = await _http.SendAsync(req, ct);
            if (resp.StatusCode == System.Net.HttpStatusCode.Unauthorized)
            {
                _log.Error($"Ack {commandId}: device token rejected (401).");
                DeviceTokenRejected?.Invoke();
                return false;
            }
            if (!resp.IsSuccessStatusCode)
            {
                _log.Error($"Ack {commandId} -> {status} failed: {(int)resp.StatusCode}");
                return false;
            }
            return true;
        }
        catch (Exception ex)
        {
            _log.Error($"Ack {commandId} failed: {ex.Message}");
            return false;
        }
    }

    // -----------------------------------------------------------------
    // Pairing (6-digit code + on-device approval). Runs before this
    // device has a token: start needs no credential, the rest use the
    // pair secret issued by start.
    // -----------------------------------------------------------------

    public sealed record PairStartResult(string PairingId, string Code, string PairSecret, string ExpiresAt);
    public sealed record PairStatusResult(string Status, string? ControllerEmail, string? DeviceName, string? Token, string? DeviceId);

    private HttpRequestMessage NewPairRequest(HttpMethod method, string path, string? pairSecret, object? body = null)
    {
        var req = new HttpRequestMessage(method, path);
        if (pairSecret is not null) req.Headers.Add("x-pair-secret", pairSecret);
        if (body is not null) req.Content = JsonContent.Create(body);
        return req;
    }

    public async Task<PairStartResult?> PairStartAsync(string hw, CancellationToken ct = default)
    {
        try
        {
            using var req = NewPairRequest(HttpMethod.Post, "pair/start", null, new
            {
                platform = "windows",
                device_info = new
                {
                    model = Environment.MachineName,
                    hw,
                    os_version = Environment.OSVersion.VersionString,
                    agent_version = AgentVersion,
                },
            });
            var doc = await SendJsonAsync(req, "Pair start", ct);
            if (doc is null) return null;
            return new PairStartResult(
                doc.Value.GetProperty("pairing_id").GetString() ?? "",
                doc.Value.GetProperty("code").GetString() ?? "",
                doc.Value.GetProperty("pair_secret").GetString() ?? "",
                doc.Value.TryGetProperty("expires_at", out var e) ? e.GetString() ?? "" : "");
        }
        catch (Exception ex) { _log.Error($"Pair start failed: {ex.Message}"); return null; }
    }

    public async Task<PairStatusResult?> PairStatusAsync(string pairingId, string pairSecret, CancellationToken ct = default)
    {
        try
        {
            using var req = NewPairRequest(HttpMethod.Get, $"pair/status?pairing_id={pairingId}", pairSecret);
            var doc = await SendJsonAsync(req, "Pair status", ct);
            if (doc is null) return null;
            string? Get(string name) =>
                doc.Value.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String
                    ? v.GetString() : null;
            return new PairStatusResult(Get("status") ?? "", Get("controller_email"), Get("device_name"), Get("token"), Get("device_id"));
        }
        catch (Exception ex) { _log.Error($"Pair status failed: {ex.Message}"); return null; }
    }

    public async Task<bool> PairApproveAsync(string pairingId, string pairSecret, CancellationToken ct = default)
    {
        try
        {
            using var req = NewPairRequest(HttpMethod.Post, "pair/approve", pairSecret, new { pairing_id = pairingId });
            var doc = await SendJsonAsync(req, "Pair approve", ct);
            return doc is not null && doc.Value.TryGetProperty("ok", out var ok) && ok.GetBoolean();
        }
        catch (Exception ex) { _log.Error($"Pair approve failed: {ex.Message}"); return false; }
    }

    public async Task<bool> PairRejectAsync(string pairingId, string pairSecret, CancellationToken ct = default)
    {
        try
        {
            using var req = NewPairRequest(HttpMethod.Post, "pair/reject", pairSecret, new { pairing_id = pairingId });
            var doc = await SendJsonAsync(req, "Pair reject", ct);
            return doc is not null && doc.Value.TryGetProperty("ok", out var ok) && ok.GetBoolean();
        }
        catch (Exception ex) { _log.Error($"Pair reject failed: {ex.Message}"); return false; }
    }

    /// <summary>Heartbeat via the engine: it stamps this device online
    /// only for the token's own device. True only on the function's
    /// explicit {ok:true} confirmation.</summary>
    public async Task<bool> HeartbeatAsync(CancellationToken ct = default)
    {
        if (!IsConfigured) return false;
        try
        {
            using var req = NewRequest(HttpMethod.Post, "device/heartbeat",
                new { agent_version = AgentVersion });
            var doc = await SendJsonAsync(req, "Heartbeat", ct);
            return doc is not null &&
                   doc.Value.TryGetProperty("ok", out var ok) && ok.GetBoolean();
        }
        catch (Exception ex)
        {
            _log.Error($"Heartbeat failed: {ex.Message}");
            return false;
        }
    }

    /// <summary>Upload one day's usage (per-app seconds + the stats
    /// block) to the same endpoint the phone uses. True only when the
    /// engine confirms it stored the rows.</summary>
    public async Task<bool> UploadUsageAsync(object payload, CancellationToken ct = default)
    {
        if (!IsConfigured) return false;
        try
        {
            using var req = NewRequest(HttpMethod.Post, "device/usage", payload);
            var doc = await SendJsonAsync(req, "Usage upload", ct);
            return doc is not null &&
                   doc.Value.TryGetProperty("ok", out var ok) && ok.GetBoolean();
        }
        catch (Exception ex)
        {
            _log.Error($"Usage upload failed: {ex.Message}");
            return false;
        }
    }

    /// <summary>Upload small PNG icons (base64) for programs, so the analytics
    /// show the real icon instead of a letter. Goes to the separate app-icons
    /// function (device-token auth), never the command engine. Cosmetic: a
    /// failure never affects anything else.</summary>
    public async Task<bool> UploadIconsAsync(
        IReadOnlyList<(string Key, string Png)> icons, CancellationToken ct = default)
    {
        if (!IsConfigured || icons.Count == 0) return false;
        try
        {
            var list = new List<Dictionary<string, object>>();
            foreach (var (key, png) in icons)
            {
                list.Add(new Dictionary<string, object> { ["app_key"] = key, ["png"] = png });
                if (list.Count >= 300) break;
            }
            var url = _config.SupabaseUrl.TrimEnd('/') + "/functions/v1/app-icons";
            using var req = new HttpRequestMessage(HttpMethod.Post, url);
            var token = DeviceTokenStore.Load();
            if (token is not null)
                req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            req.Content = JsonContent.Create(new Dictionary<string, object> { ["icons"] = list });
            using var resp = await _http.SendAsync(req, ct);
            if (!resp.IsSuccessStatusCode) return false;
            var doc = await resp.Content.ReadFromJsonAsync<JsonElement>(_json, ct);
            return doc.TryGetProperty("ok", out var ok) && ok.GetBoolean();
        }
        catch (Exception ex)
        {
            _log.Error($"Icon upload failed: {ex.Message}");
            return false;
        }
    }

    /// <summary>Everything the server decides for this device. A null part means
    /// the server did not say: keep what is already here.</summary>
    public sealed record Sync(List<AppRule> Rules, Dictionary<string, int>? Limits, string? Alarms, string? Partner, string? DeviceId, long UsageReset, string? Daily);

    /// <summary>Null when the fetch failed; empty lists are real answers.</summary>
    public async Task<Sync?> FetchSyncAsync(CancellationToken ct = default)
    {
        if (!IsConfigured) return null;
        try
        {
            using var req = NewRequest(HttpMethod.Get, $"device/rules?day={Wall.Now:yyyy-MM-dd}&from={new DateTimeOffset(Wall.Now.Date).ToUnixTimeMilliseconds()}");
            if (await SendJsonAsync(req, "App-rule fetch", ct) is not { } d || !d.TryGetProperty("rules", out var arr)) return null;
            Dictionary<string, int>? limits = null;
            if (d.TryGetProperty("limits", out var l) && l.ValueKind == JsonValueKind.Array)
            {
                limits = new(StringComparer.OrdinalIgnoreCase);
                foreach (var x in l.EnumerateArray())
                    if (x.GetProperty("app_key").GetString() is { } k) limits[k] = x.GetProperty("daily_minutes").GetInt32();
            }
            return new Sync(arr.Deserialize<List<AppRule>>(_json) ?? new(), limits,
                d.TryGetProperty("alarms", out var a) ? a.GetRawText() : null,
                d.TryGetProperty("partner", out var p) ? p.GetRawText() : null,
                d.TryGetProperty("device_id", out var i) ? i.GetString() : null,
                d.TryGetProperty("usage_reset", out var z) && z.ValueKind == JsonValueKind.Number ? z.GetInt64() : 0,
                d.TryGetProperty("daily", out var dl) && dl.ValueKind == JsonValueKind.Object ? dl.GetRawText() : null);
        }
        catch (Exception ex) { _log.Error($"App-rule fetch failed: {ex.Message}"); return null; }
    }

    /// <summary>Program names on this computer, for whoever locks them.</summary>
    public async Task<bool> UploadAppsAsync(IEnumerable<(string Key, string Label)> apps, CancellationToken ct = default)
    {
        try
        {
            using var req = NewRequest(HttpMethod.Post, "device/apps", new { apps = apps.Select(a => new { key = a.Key, label = a.Label }) });
            return await SendJsonAsync(req, "Apps upload", ct) is { } d && d.TryGetProperty("ok", out var ok) && ok.GetBoolean();
        }
        catch (Exception ex) { _log.Error($"Apps upload failed: {ex.Message}"); return false; }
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
