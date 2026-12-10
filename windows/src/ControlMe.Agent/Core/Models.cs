using System;
using System.Collections.Generic;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace ControlMe.Agent.Core;

/// <summary>Command lifecycle — mirrors the backend `commands` table exactly.
/// A command is only shown as Success after the device acks it; the UI must
/// never promote Pending/Delivered to Success on its own.</summary>
public enum CommandStatus
{
    Pending,
    Delivered,
    Executing,
    Success,
    Failed,
    Expired,
}

public enum CommandType
{
    LockApp,
    UnlockApp,
    BlockApp,
    AllowApp,
    GetInstalledApps,
    GetUsage,
    Ping,
    StartScreenShare,
    StopScreenShare,
    LockDevice,
    Unknown,
}

public sealed class Command
{
    [JsonPropertyName("id")] public Guid Id { get; set; }
    [JsonPropertyName("device_id")] public string DeviceId { get; set; } = string.Empty;
    [JsonPropertyName("type")] public string TypeRaw { get; set; } = string.Empty;
    // JsonElement values, not string: payloads legitimately contain numbers
    // (e.g. TEMP_LOCK duration_seconds) and booleans, and a
    // Dictionary<string,string> makes the whole command fail to parse.
    [JsonPropertyName("payload")] public Dictionary<string, JsonElement> Payload { get; set; } = new();

    /// <summary>First non-empty string payload value among the given keys.
    /// App commands have been spelled three ways across the codebase
    /// (executable / app_id / package_name); accept all of them.</summary>
    public string? PayloadString(params string[] keys)
    {
        foreach (var key in keys)
            if (Payload.TryGetValue(key, out var v) &&
                v.ValueKind == JsonValueKind.String &&
                v.GetString() is { Length: > 0 } s)
                return s;
        return null;
    }
    [JsonPropertyName("status")] public string StatusRaw { get; set; } = "pending";
    [JsonPropertyName("created_at")] public DateTimeOffset CreatedAt { get; set; }
    [JsonPropertyName("expires_at")] public DateTimeOffset? ExpiresAt { get; set; }

    [JsonIgnore]
    public CommandType Type => TypeRaw.ToUpperInvariant() switch
    {
        "LOCK_APP" => CommandType.LockApp,
        "UNLOCK_APP" => CommandType.UnlockApp,
        "BLOCK_APP" => CommandType.BlockApp,
        "ALLOW_APP" => CommandType.AllowApp,
        "GET_INSTALLED_APPS" => CommandType.GetInstalledApps,
        "GET_USAGE" => CommandType.GetUsage,
        "PING" => CommandType.Ping,
        "START_SCREEN_SHARE" => CommandType.StartScreenShare,
        "STOP_SCREEN_SHARE" => CommandType.StopScreenShare,
        "LOCK_DEVICE" => CommandType.LockDevice,
        _ => CommandType.Unknown,
    };

    [JsonIgnore]
    public CommandStatus Status => StatusRaw.ToLowerInvariant() switch
    {
        "pending" => CommandStatus.Pending,
        "delivered" => CommandStatus.Delivered,
        "executing" => CommandStatus.Executing,
        "success" => CommandStatus.Success,
        "failed" => CommandStatus.Failed,
        "expired" => CommandStatus.Expired,
        _ => CommandStatus.Pending,
    };

    public bool IsExpired => ExpiresAt.HasValue && ExpiresAt.Value < DateTimeOffset.UtcNow;
}

public sealed class CommandResult
{
    public bool Ok { get; set; }
    public string Message { get; set; } = string.Empty;
    public Dictionary<string, object>? Data { get; set; }
    public static CommandResult Success(string msg, Dictionary<string, object>? data = null)
        => new() { Ok = true, Message = msg, Data = data };
    public static CommandResult Fail(string msg) => new() { Ok = false, Message = msg };
}

/// <summary>A managed device as the backend sees it.</summary>
public sealed class Device
{
    [JsonPropertyName("id")] public string Id { get; set; } = string.Empty;
    [JsonPropertyName("name")] public string Name { get; set; } = string.Empty;
    [JsonPropertyName("platform")] public string Platform { get; set; } = "windows";
    [JsonPropertyName("status")] public string Status { get; set; } = "offline";
    [JsonPropertyName("last_seen_at")] public DateTimeOffset? LastSeenAt { get; set; }
}

/// <summary>
/// One app rule: which executable is blocked/allowed, and when.
/// Schedules are evaluated locally by AppBlocker so enforcement survives
/// a network outage; the backend is the source of truth on next sync.
/// </summary>
public sealed class AppRule
{
    // Property names below map to the backend `app_rules` columns
    // (app_id / app_label / action / schedule). Without these attributes
    // server rules deserialised to empty executables and never enforced.
    private string _executable = string.Empty;
    [JsonPropertyName("app_id")]
    public string Executable // e.g. "chrome.exe"
    {
        get => _executable;
        // Ignore null/empty so an Android rule (app_id null, package_name
        // set) cannot wipe the fallback identifier, in any column order.
        set { if (!string.IsNullOrEmpty(value)) _executable = value; }
    }

    /// <summary>Android spelling of the same identifier; only used as a
    /// fallback when app_id is absent.</summary>
    [JsonPropertyName("package_name")]
    public string? PackageName
    {
        get => null;
        set { if (Executable.Length == 0 && !string.IsNullOrEmpty(value)) Executable = value; }
    }

    private string _displayName = string.Empty;
    [JsonPropertyName("app_label")]
    public string DisplayName
    {
        get => _displayName;
        set => _displayName = value ?? string.Empty;
    }

    [JsonIgnore]
    public bool Blocked { get; set; }

    /// <summary>Backend rule_action enum: lock/block enforce, unlock/allow don't.</summary>
    [JsonPropertyName("action")]
    public string Action
    {
        get => Blocked ? "block" : "allow";
        set => Blocked = value is "lock" or "block";
    }

    [JsonIgnore]
    public TimeOnly? AllowedFrom { get; set; } // null = rule applies all day
    [JsonIgnore]
    public TimeOnly? AllowedUntil { get; set; }

    /// <summary>Backend schedule jsonb, e.g.
    /// {"type":"daily","start":"22:00","end":"07:00"} — the window in which
    /// the rule is ACTIVE (null = always active). Converted here to the
    /// complementary allowed window IsActiveNow evaluates. A "days" array,
    /// if present, is not yet honoured.</summary>
    [JsonPropertyName("schedule")]
    public JsonElement? Schedule
    {
        get => null;
        set
        {
            if (value is not { ValueKind: JsonValueKind.Object } s) return;
            if (s.TryGetProperty("start", out var start) &&
                s.TryGetProperty("end", out var end) &&
                start.ValueKind == JsonValueKind.String &&
                end.ValueKind == JsonValueKind.String &&
                TimeOnly.TryParse(start.GetString(), out var from) &&
                TimeOnly.TryParse(end.GetString(), out var until))
            {
                AllowedFrom = until;
                AllowedUntil = from;
            }
        }
    }
    public bool IsActiveNow
    {
        get
        {
            if (!Blocked) return false;
            if (AllowedFrom is null || AllowedUntil is null) return true;
            var now = TimeOnly.FromDateTime(DateTime.Now);
            return AllowedFrom < AllowedUntil
                ? now < AllowedFrom.Value || now >= AllowedUntil.Value
                : now < AllowedFrom.Value && now >= AllowedUntil.Value;
        }
    }
}

public sealed class InstalledApp
{
    public string DisplayName { get; set; } = string.Empty;
    public string Version { get; set; } = string.Empty;
    public string? UninstallKey { get; set; }
    public string? ExecutablePath { get; set; }
    public bool IsBlocked { get; set; }
}

public sealed class AppUsageEntry
{
    public string ProcessName { get; set; } = string.Empty;
    public double CpuPercent { get; set; }
    public long WorkingSetBytes { get; set; }
    public DateTimeOffset SampledAt { get; set; } = DateTimeOffset.UtcNow;
}
