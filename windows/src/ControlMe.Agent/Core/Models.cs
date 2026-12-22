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
    TempLock,
    GetInstalledApps,
    GetUsage,
    Ping,
    LockDevice,
    UnlockDevice,
    PressHome,
    PressBack,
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

    /// <summary>Integer payload value (JSON number or numeric string),
    /// e.g. TEMP_LOCK duration_seconds; null when absent/invalid.</summary>
    public long? PayloadLong(string key)
    {
        if (!Payload.TryGetValue(key, out var v)) return null;
        if (v.ValueKind == JsonValueKind.Number && v.TryGetInt64(out var n)) return n;
        if (v.ValueKind == JsonValueKind.Number && v.TryGetDouble(out var d) &&
            d == Math.Floor(d) && Math.Abs(d) < 9e15) return (long)d;
        if (v.ValueKind == JsonValueKind.String &&
            long.TryParse(v.GetString(), out var s)) return s;
        return null;
    }

    /// <summary>Floating-point payload value (JSON number or numeric
    /// string), e.g. REMOTE_INPUT x/y fractions; null when absent/invalid.</summary>
    public double? PayloadDouble(string key)
    {
        if (!Payload.TryGetValue(key, out var v)) return null;
        if (v.ValueKind == JsonValueKind.Number && v.TryGetDouble(out var d)) return d;
        if (v.ValueKind == JsonValueKind.String &&
            double.TryParse(v.GetString(), System.Globalization.NumberStyles.Float,
                System.Globalization.CultureInfo.InvariantCulture, out var s)) return s;
        return null;
    }

    /// <summary>Boolean payload value (JSON true/false); false when absent.</summary>
    public bool PayloadBool(string key)
        => Payload.TryGetValue(key, out var v) && v.ValueKind == JsonValueKind.True;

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
        "TEMP_LOCK" => CommandType.TempLock,
        "GET_INSTALLED_APPS" => CommandType.GetInstalledApps,
        "GET_USAGE" => CommandType.GetUsage,
        "PING" => CommandType.Ping,
        "LOCK_DEVICE" => CommandType.LockDevice,
        "UNLOCK_DEVICE" => CommandType.UnlockDevice,
        "PRESS_HOME" => CommandType.PressHome,
        "PRESS_BACK" => CommandType.PressBack,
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

    /// <summary>ISO weekdays (Mon=1 .. Sun=7) on which the schedule window
    /// STARTS; null = every day. An overnight window (e.g. 22:00-07:00)
    /// listed for Monday is therefore still active Tuesday 06:00.</summary>
    [JsonIgnore]
    public HashSet<int>? ActiveDays { get; set; }

    /// <summary>TEMP_LOCK expiry: when set, the rule blocks until this
    /// instant regardless of any schedule, then stops applying (the
    /// watcher prunes it). Null = permanent/scheduled rule. Persisted in
    /// rules.db so a restart neither extends nor drops the lock.</summary>
    [JsonIgnore]
    public DateTimeOffset? BlockedUntil { get; set; }

    /// <summary>End of a one-off timed lock set on the website.</summary>
    [JsonIgnore]
    public DateTimeOffset? Until { get; set; }

    /// <summary>When this lock opens, or null when it does not by itself.</summary>
    public DateTime? OpensAt(DateTime now)
    {
        if ((Until ?? BlockedUntil) is { } u) return u.LocalDateTime;
        if (AllowedFrom is not { } t) return null;
        var at = now.Date + t.ToTimeSpan();
        return at > now ? at : at.AddDays(1);
    }

    /// <summary>Backend schedule jsonb, e.g.
    /// {"type":"daily","start":"22:00","end":"07:00","days":[1,2,3,4,5]} —
    /// the window in which the rule is ACTIVE (null = always active).
    /// Converted here to the complementary allowed window IsActiveNow
    /// evaluates; "days" uses ISO numbering (Mon=1 .. Sun=7), so [1..5]
    /// is Mon-Fri. A present-but-empty/invalid "days" array means the
    /// rule is never active, rather than silently applying every day.</summary>
    [JsonPropertyName("schedule")]
    public JsonElement? Schedule
    {
        get => null;
        set
        {
            if (value is not { ValueKind: JsonValueKind.Object } s) return;
            // "For an hour": over once this instant passes.
            if (s.TryGetProperty("until", out var once) && once.ValueKind == JsonValueKind.String &&
                DateTimeOffset.TryParse(once.GetString(), System.Globalization.CultureInfo.InvariantCulture,
                    System.Globalization.DateTimeStyles.AssumeUniversal, out var end1))
                Until = end1;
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
            if (s.TryGetProperty("days", out var days) &&
                days.ValueKind == JsonValueKind.Array)
            {
                ActiveDays = new HashSet<int>();
                foreach (var d in days.EnumerateArray())
                    if (d.ValueKind == JsonValueKind.Number &&
                        d.TryGetInt32(out var iso) && iso is >= 1 and <= 7)
                        ActiveDays.Add(iso);
            }
        }
    }

    public bool IsActiveNow => IsActiveAt(DateTime.Now);

    public bool IsActiveAt(DateTime localNow)
    {
        if (!Blocked) return false;
        if (Until is { } over && new DateTimeOffset(DateTime.SpecifyKind(localNow, DateTimeKind.Local)) >= over) return false;
        if (BlockedUntil.HasValue)
            return new DateTimeOffset(
                DateTime.SpecifyKind(localNow, DateTimeKind.Local)) < BlockedUntil.Value;
        var now = TimeOnly.FromDateTime(localNow);
        bool inWindow;
        // Day the current active window started (for overnight windows
        // the early-morning part belongs to the previous day's window).
        var windowStartDay = localNow;
        if (AllowedFrom is null || AllowedUntil is null)
        {
            inWindow = true;
        }
        else if (AllowedFrom < AllowedUntil)
        {
            // Active window wraps midnight (e.g. blocked 22:00-07:00).
            inWindow = now < AllowedFrom.Value || now >= AllowedUntil.Value;
            if (now < AllowedFrom.Value) windowStartDay = localNow.AddDays(-1);
        }
        else
        {
            inWindow = now < AllowedFrom.Value && now >= AllowedUntil.Value;
        }
        if (!inWindow) return false;
        if (ActiveDays is null) return true;
        // .NET DayOfWeek is Sun=0..Sat=6; convert to ISO Mon=1..Sun=7.
        var isoDay = ((int)windowStartDay.DayOfWeek + 6) % 7 + 1;
        return ActiveDays.Contains(isoDay);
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
