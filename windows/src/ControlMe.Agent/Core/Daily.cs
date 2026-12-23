using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace ControlMe.Agent.Core;

/// <summary>
/// What the computer reminds of by itself: the goal nearly used up, five
/// minutes in the evening, a device gone quiet, and which programs get a
/// pause before opening. Same rules and words as Daily.kt on the phone.
/// The facts come from the screens at once and from the server with every sync.
/// </summary>
public static class Daily
{
    public sealed record Note(string Title, string Text, string Page);

    private static JsonObject? _data;
    private static readonly object Gate = new();
    private static string Today => DateTime.Now.ToString("yyyy-MM-dd");

    public static JsonObject Data() { lock (Gate) { if (_data is null) try { _data = JsonNode.Parse(LocalState.Get("daily")) as JsonObject; } catch { } return _data ??= new(); } }
    public static void Set(string json)
    {
        if (JsonNode.Parse(json) is not JsonObject d) return;
        if (!d.ContainsKey("quiet") && Data()["quiet"] is { } q) d["quiet"] = q.DeepClone();
        d["day"] = Today;
        lock (Gate) { _data = d; _pauses = null; }
        LocalState.Set("daily", d.ToJsonString());
    }

    private static long Num(JsonObject d, string k, long or = 0) { try { return d[k]?.GetValue<long>() ?? or; } catch { return or; } }
    private static bool Flag(JsonObject d, string k) { try { return d[k]?.GetValue<bool>() ?? true; } catch { return true; } }
    public static string Spoken(long s) { var (h, m) = (s / 3600, s % 3600 / 60); return h > 0 && m > 0 ? $"{h}س {m}د" : h > 0 ? $"{h}س" : $"{m}د"; }
    private static bool Once(string key, string value) { if (LocalState.Get(key) == value) return false; LocalState.Set(key, value); return true; }

    /// <summary>What to say now, if anything. Called every few seconds while someone is here.</summary>
    public static Note? Due(long usedHere, DateTime now)
    {
        var d = Data(); var same = (string?)d["day"] == Today;
        var lim = Num(d, "goal") * 60;
        if (lim > 0 && Flag(d, "goal_on"))
        {
            var left = lim - usedHere - (same ? Num(d, "others") : 0); var day = $"{Today}:{lim}";
            if (left <= 0) { if (Once("goal_told", day + ":2")) return new("هدف النهارده خلص", $"استخدمت {Spoken(lim - left)} من {Spoken(lim)}.", "habits"); }
            else if (left <= Math.Min(1800, lim / 4) && LocalState.Get("goal_told") != day + ":2" && Once("goal_told", day + ":1"))
                return new($"فاضلك {Spoken(Math.Max(60, left))}", $"وتوصل لهدف النهارده، {Spoken(lim)}.", "habits");
        }
        if (d.ContainsKey("evening_min") && Flag(d, "evening_on"))
        {
            var min = now.Hour * 60 + now.Minute; var at = Num(d, "evening_min");
            if (min >= at && min < at + 120 && Once("evening_told", Today))
            {
                var (done, left) = (same ? Num(d, "done") : 0, Num(d, "left"));
                var parts = new[] { done == 0 ? "" : done == 1 ? "خلصت مهمة" : done == 2 ? "خلصت مهمتين" : done <= 10 ? $"خلصت {done} مهام" : $"خلصت {done} مهمة", left > 0 ? $"فاضل {left}" : "" }.Where(x => x.Length > 0).ToArray();
                return new("يومك خلص", parts.Length > 0 ? string.Join("، ", parts) : "رتّب بكرة في دقيقة", "evening");
            }
        }
        if (d["remind"] is JsonArray tasks)
        {
            var ms = new DateTimeOffset(now).ToUnixTimeMilliseconds(); var told = LocalState.Get("remind_told").Split('|', StringSplitOptions.RemoveEmptyEntries).ToList();
            foreach (var x in tasks.OfType<JsonObject>())
            {
                var at = Num(x, "at"); var key = $"{x["id"]}@{at}";
                if (at > ms || ms - at > 2 * 3_600_000 || told.Contains(key)) continue;
                told.Add(key); LocalState.Set("remind_told", string.Join('|', told.TakeLast(60)));
                return new((string?)x["title"] ?? "", "مهمة ميعادها دلوقتي", "tasks");
            }
        }
        if (d["water"] is JsonObject w && Flag(w, "on") && now.Hour is >= 10 and <= 21)
        {
            var (cups, of) = (same ? Num(w, "cups") : 0, Num(w, "of", 8)); var ms = new DateTimeOffset(now).ToUnixTimeMilliseconds();
            var last = Math.Max(new DateTimeOffset(now.Date.AddHours(8)).ToUnixTimeMilliseconds(), Math.Max(same ? Num(w, "last") : 0, long.TryParse(LocalState.Get("water_told"), out var v) ? v : 0));
            if (cups < of && ms - last >= 2 * 3_600_000) { LocalState.Set("water_told", ms.ToString()); return new("اشرب مياه", $"شربت {cups} من {of} النهارده.", "food"); }
        }
        if (d["quiet"] is JsonArray { Count: > 0 } q && Once("quiet_told", string.Join(",", q.Select(x => $"{x!["id"]}{x["seen"]}"))))
            return new(string.Join(" و", q.Select(x => $"«{x!["name"]}»")) + " ما بعتش أرقام من يومين", "افتح محاميحو عليه عشان الحساب والقفل يفضلوا شغالين.", "devices");
        return null;
    }

    // ---- «وقفة قبل ما تفتح» ----

    /// <summary>Coming back this soon is the same visit.</summary>
    private static readonly TimeSpan Visit = TimeSpan.FromMinutes(3);
    private static readonly Dictionary<string, DateTime> Ok = new();
    private static Dictionary<string, string>? _pauses;

    private static Dictionary<string, string> Pauses()
    {
        lock (Gate) if (_pauses is not null) return _pauses;
        var all = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        try { foreach (var p in Data()["pauses"] as JsonArray ?? new()) foreach (var k in p!["keys"]!.AsArray()) all[k!.GetValue<string>()] = p["label"]?.GetValue<string>() ?? ""; } catch { }
        lock (Gate) return _pauses = all;
    }

    /// <summary>This program is in front now. Its name = put the question over it; null = leave it.</summary>
    public static string? Ask(string exe, DateTime now)
    {
        if (!Pauses().TryGetValue(exe, out var label)) return null;
        if (Ok.TryGetValue(exe, out var until) && until > now) { Ok[exe] = now + Visit; return null; }
        return label.Length > 0 ? label : exe;
    }
    public static void Answered(string exe, bool opened, string why, DateTime now)
    {
        if (opened) Ok[exe] = now + Visit;
        var log = (JsonNode.Parse(PauseLog()) as JsonArray)!;
        log.Add(new JsonArray(new DateTimeOffset(now).ToUnixTimeMilliseconds(), exe, opened ? 1 : 0, why));
        while (log.Count > 400) log.RemoveAt(0);
        LocalState.Set("pause_log", log.ToJsonString());
    }
    public static string PauseLog() { var s = LocalState.Get("pause_log"); return s.StartsWith('[') ? s : "[]"; }
}
