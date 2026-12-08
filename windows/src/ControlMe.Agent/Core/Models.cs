using System;
using System.Collections.Generic;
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
    [JsonPropertyName("payload")] public Dictionary<string, string> Payload { get; set; } = new();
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
    public string Executable { get; set; } = string.Empty; // e.g. "chrome.exe"
    public string DisplayName { get; set; } = string.Empty;
    public bool Blocked { get; set; }
    public TimeOnly? AllowedFrom { get; set; } // null = rule applies all day
    public TimeOnly? AllowedUntil { get; set; }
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
