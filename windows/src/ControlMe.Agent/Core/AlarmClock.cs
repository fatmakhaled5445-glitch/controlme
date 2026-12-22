using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;

namespace ControlMe.Agent.Core;

/// <summary>
/// Which alarm is due. No timers and no sound in here, so it can be tested
/// with made-up times: call <see cref="Due"/> about once a second.
/// </summary>
public sealed class AlarmClock
{
    /// <summary>Woke from sleep a little late? Still ring.</summary>
    public static readonly TimeSpan Late = TimeSpan.FromMinutes(15);

    private readonly object _gate = new();
    private readonly Func<string, string> _get;
    private readonly Action<string, string> _set;
    private DateTime _last;
    private DateTime? _snoozeAt;
    private string? _snoozed;
    private int _snoozeLeft;

    public AlarmClock(Func<string, string> get, Action<string, string> set, DateTime now)
    { _get = get; _set = set; _last = now; }

    public void FromApp(string alarms, bool pending)
    { lock (_gate) { _set("alarms", alarms); _set("alarms_pending", pending ? "1" : ""); } }

    /// <summary>The server's copy, unless the screens hold a newer one.</summary>
    public void FromServer(string alarms) { lock (_gate) if (_get("alarms_pending") != "1") _set("alarms", alarms); }

    /// <summary>One-time alarms that already rang; the screens switch them off.</summary>
    public string[] Fired() => _get("alarms_fired").Split(',', StringSplitOptions.RemoveEmptyEntries);
    public void ForgetFired(IEnumerable<string> ids) { lock (_gate) _set("alarms_fired", string.Join(",", Fired().Except(ids))); }

    /// <summary>The alarm (JSON) to ring now and its snoozes left, or null.</summary>
    public (string Alarm, int Snoozes)? Due(DateTime now)
    {
        lock (_gate)
        {
            var from = _last; _last = now;
            // Clock moved back, or a long sleep: only look at the recent past.
            if (from > now) return null;
            if (now - from > Late) from = now - Late;
            if (_snoozeAt is { } s && s <= now)
            {
                _snoozeAt = null;
                if (_snoozed is not null && s > now - Late) return (_snoozed, _snoozeLeft);
            }
            var fired = Fired();
            try
            {
                using var doc = JsonDocument.Parse(_get("alarms") is { Length: > 0 } t ? t : "[]");
                foreach (var a in doc.RootElement.EnumerateArray())
                {
                    if (!a.GetProperty("enabled").GetBoolean() || !a.GetProperty("on_pc").GetBoolean()) continue;
                    if (fired.Contains(a.GetProperty("id").GetString())) continue;
                    var days = Days(a);
                    foreach (var day in new[] { now.Date, now.Date.AddDays(-1) })
                    {
                        var at = day.AddHours(a.GetProperty("hour").GetInt32()).AddMinutes(a.GetProperty("minute").GetInt32());
                        if (at <= from || at > now) continue;
                        if (days.Count > 0 && !days.Contains(((int)at.DayOfWeek + 6) % 7 + 1)) continue;
                        return (a.GetRawText(), a.TryGetProperty("snooze", out var n) ? n.GetInt32() : 1);
                    }
                }
            }
            catch (Exception e) when (e is JsonException or KeyNotFoundException or InvalidOperationException) { }
            return null;
        }
    }

    private static List<int> Days(JsonElement a) => a.TryGetProperty("days", out var d) && d.ValueKind == JsonValueKind.Array
        ? d.EnumerateArray().Select(x => x.GetInt32()).ToList() : new();

    public void Stopped(string alarm)
    {
        lock (_gate)
        {
            _snoozeAt = null;
            using var doc = JsonDocument.Parse(alarm);
            if (Days(doc.RootElement).Count == 0 && doc.RootElement.GetProperty("id").GetString() is { } id)
                _set("alarms_fired", string.Join(",", Fired().Append(id).Distinct()));
        }
    }

    public void Snooze(string alarm, int left, DateTime now) { lock (_gate) { _snoozed = alarm; _snoozeLeft = left; _snoozeAt = now.AddMinutes(5); } }
}
