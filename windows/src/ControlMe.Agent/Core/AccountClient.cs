using System;
using System.Collections.Generic;
using System.Globalization;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;

namespace ControlMe.Agent.Core;

/// <summary>
/// The OPTIONAL personal-account layer for the productivity tabs (الإنتاجية /
/// الأفكار / جدولي / النوم). It signs the owner in to their own Mahameho
/// account against Supabase Auth and talks to PostgREST with the resulting
/// user JWT, so RLS (owner_id = auth.uid()) limits it to that user's own
/// rows. It is a completely separate channel from the device agent: it never
/// calls command-engine and never uses the device token, and the device
/// token never reaches these tables. Email/password only; the session is
/// stored encrypted (AccountStore) and refreshed on 401.
/// </summary>
public sealed class AccountClient
{
    private readonly AgentConfig _config;
    private readonly AgentLogger _log;
    private readonly HttpClient _http = new() { Timeout = TimeSpan.FromSeconds(20) };
    private readonly string _rest;
    private readonly string _auth;
    private readonly string _anon;

    public AccountClient(AgentConfig config, AgentLogger log)
    {
        _config = config;
        _log = log;
        _anon = config.SupabaseAnonKey ?? string.Empty;
        var b = (config.SupabaseUrl ?? string.Empty).TrimEnd('/');
        _rest = b + "/rest/v1";
        _auth = b + "/auth/v1";
    }

    public bool IsConfigured => !string.IsNullOrWhiteSpace(_config.SupabaseUrl)
                                && !string.IsNullOrWhiteSpace(_anon);
    public bool IsSignedIn => AccountStore.IsSignedIn;
    public string? Email => AccountStore.Load()?.Email;

    // ---- models ----
    public sealed record TaskRow(string Id, string Title, string? Note, bool Done, int Sort);
    public sealed record ExerciseRow(string Id, string Name, string Period, int Target, string? Emoji, int Sort, int Count);
    public sealed record NoteRow(string Id, string Title, string Body, bool Pinned);
    public sealed record PlanRow(string Id, string Day, string Start, string End, string Title, bool Done);
    public sealed record SleepRow(string Day, string? Bedtime, string? WakeAt, int Minutes, int? Quality, string Note);
    public sealed record DeviceInfo(string Id, string Name, string Platform);
    public sealed record UsageRow(string DeviceId, string Day, string AppKey, string AppLabel, long Seconds);

    // =====================================================================
    // Auth
    // =====================================================================

    public async Task<(bool ok, string? error)> SignInAsync(string email, string password)
    {
        var (ok, text) = await PostAsync($"{_auth}/token?grant_type=password",
            new Dictionary<string, object> { ["email"] = email.Trim(), ["password"] = password }, null);
        if (!ok) return (false, AuthError(text));
        var s = ParseSession(text, email.Trim());
        if (s is null) return (false, "رد غير متوقّع من الخادم.");
        AccountStore.Save(s);
        return (true, null);
    }

    public void SignOut()
    {
        var s = AccountStore.Load();
        if (s is not null)
            _ = PostAsync($"{_auth}/logout", new Dictionary<string, object>(), s.AccessToken);
        AccountStore.Clear();
    }

    private async Task<string?> RefreshAsync()
    {
        var s = AccountStore.Load();
        if (s is null) return null;
        var (ok, text) = await PostAsync($"{_auth}/token?grant_type=refresh_token",
            new Dictionary<string, object> { ["refresh_token"] = s.RefreshToken }, null);
        if (!ok) return null;
        var ns = ParseSession(text, s.Email);
        if (ns is null || string.IsNullOrWhiteSpace(ns.AccessToken)) return null;
        if (string.IsNullOrWhiteSpace(ns.RefreshToken)) ns.RefreshToken = s.RefreshToken;
        if (string.IsNullOrWhiteSpace(ns.UserId)) ns.UserId = s.UserId;
        AccountStore.Save(ns);
        return ns.AccessToken;
    }

    private static AccountStore.Session? ParseSession(string text, string fallbackEmail)
    {
        try
        {
            using var doc = JsonDocument.Parse(text);
            var r = doc.RootElement;
            var access = r.TryGetProperty("access_token", out var a) ? a.GetString() ?? "" : "";
            var refresh = r.TryGetProperty("refresh_token", out var rf) ? rf.GetString() ?? "" : "";
            if (access.Length == 0 || refresh.Length == 0) return null;
            string email = fallbackEmail, uid = "";
            if (r.TryGetProperty("user", out var u) && u.ValueKind == JsonValueKind.Object)
            {
                if (u.TryGetProperty("id", out var idv)) uid = idv.GetString() ?? "";
                if (u.TryGetProperty("email", out var ev) && !string.IsNullOrWhiteSpace(ev.GetString()))
                    email = ev.GetString()!;
            }
            return new AccountStore.Session { AccessToken = access, RefreshToken = refresh, Email = email, UserId = uid };
        }
        catch { return null; }
    }

    private static string AuthError(string body)
    {
        try
        {
            using var doc = JsonDocument.Parse(body);
            var r = doc.RootElement;
            string? msg = null;
            foreach (var key in new[] { "error_description", "msg", "error", "message" })
                if (r.TryGetProperty(key, out var v) && !string.IsNullOrWhiteSpace(v.GetString()))
                { msg = v.GetString(); break; }
            if (msg is null) return "تعذّر تسجيل الدخول.";
            if (msg.Contains("Invalid", StringComparison.OrdinalIgnoreCase) ||
                msg.Contains("credential", StringComparison.OrdinalIgnoreCase))
                return "الإيميل أو الباسورد غلط.";
            return msg;
        }
        catch { return "تعذّر تسجيل الدخول."; }
    }

    // =====================================================================
    // Tasks
    // =====================================================================

    public async Task<List<TaskRow>?> ListTasksAsync()
    {
        var body = await GetAsync($"{_rest}/tasks?select=id,title,note,done,sort&order=done.asc,sort.asc,created_at.asc");
        if (body is null) return null;
        try
        {
            var list = new List<TaskRow>();
            using var doc = JsonDocument.Parse(body);
            foreach (var e in doc.RootElement.EnumerateArray())
                list.Add(new TaskRow(
                    Str(e, "id"), Str(e, "title"), NStr(e, "note"), Bool(e, "done"), Int(e, "sort")));
            return list;
        }
        catch { return null; }
    }

    public async Task<bool> AddTaskAsync(string title)
    {
        var uid = AccountStore.Load()?.UserId;
        if (string.IsNullOrEmpty(uid)) return false;
        var (ok, _) = await SendAsync(HttpMethod.Post, $"{_rest}/tasks",
            new Dictionary<string, object> { ["owner_id"] = uid, ["title"] = title.Trim() }, "return=minimal");
        return ok;
    }

    public async Task<bool> SetTaskDoneAsync(string id, bool done)
    {
        var patch = new Dictionary<string, object?> { ["done"] = done, ["done_at"] = done ? DateTime.UtcNow.ToString("o") : null };
        var (ok, _) = await SendAsync(HttpMethod.Patch, $"{_rest}/tasks?id=eq.{id}", patch, "return=minimal");
        return ok;
    }

    public async Task<bool> DeleteTaskAsync(string id)
    {
        var (ok, _) = await SendAsync(HttpMethod.Delete, $"{_rest}/tasks?id=eq.{id}", null, "return=minimal");
        return ok;
    }

    // =====================================================================
    // Exercises (habits) + their per-period counters
    // =====================================================================

    public static string PeriodKey(string period) =>
        period == "monthly" ? DateTime.Now.ToString("yyyy-MM") : DateTime.Now.ToString("yyyy-MM-dd");

    public async Task<List<ExerciseRow>?> ListExercisesAsync()
    {
        var body = await GetAsync($"{_rest}/exercises?select=id,name,period,target,emoji,sort&order=sort.asc,created_at.asc");
        if (body is null) return null;
        var exs = new List<(string Id, string Name, string Period, int Target, string? Emoji, int Sort)>();
        try
        {
            using var doc = JsonDocument.Parse(body);
            foreach (var e in doc.RootElement.EnumerateArray())
                exs.Add((Str(e, "id"), Str(e, "name"), NStr(e, "period") ?? "daily", Int(e, "target", 1), NStr(e, "emoji"), Int(e, "sort")));
        }
        catch { return null; }

        // Pull today's + this-month's counters in one go, then match per exercise.
        var today = DateTime.Now.ToString("yyyy-MM-dd");
        var month = DateTime.Now.ToString("yyyy-MM");
        var counts = new Dictionary<string, int>(); // exerciseId|periodKey -> count
        var logsBody = await GetAsync($"{_rest}/exercise_logs?select=exercise_id,period_key,count&period_key=in.(\"{today}\",\"{month}\")");
        if (logsBody is not null)
        {
            try
            {
                using var doc = JsonDocument.Parse(logsBody);
                foreach (var e in doc.RootElement.EnumerateArray())
                    counts[$"{Str(e, "exercise_id")}|{Str(e, "period_key")}"] = Int(e, "count");
            }
            catch { /* ignore, counts default 0 */ }
        }

        var result = new List<ExerciseRow>();
        foreach (var x in exs)
        {
            var key = $"{x.Id}|{PeriodKey(x.Period)}";
            result.Add(new ExerciseRow(x.Id, x.Name, x.Period, x.Target, x.Emoji, x.Sort,
                counts.TryGetValue(key, out var c) ? c : 0));
        }
        return result;
    }

    public async Task<bool> AddExerciseAsync(string name, string? emoji, int target, string period)
    {
        var uid = AccountStore.Load()?.UserId;
        if (string.IsNullOrEmpty(uid)) return false;
        var row = new Dictionary<string, object?>
        {
            ["owner_id"] = uid,
            ["name"] = name.Trim(),
            ["period"] = period == "monthly" ? "monthly" : "daily",
            ["target"] = Math.Max(1, target),
            ["emoji"] = string.IsNullOrWhiteSpace(emoji) ? null : emoji!.Trim(),
        };
        var (ok, _) = await SendAsync(HttpMethod.Post, $"{_rest}/exercises", row, "return=minimal");
        return ok;
    }

    /// <summary>Change one habit's counter for its current period by +1 / -1
    /// (read-then-write, since exercise_logs has no upsert key here).</summary>
    public async Task<bool> StepExerciseAsync(string exerciseId, string period, int delta)
    {
        var uid = AccountStore.Load()?.UserId;
        if (string.IsNullOrEmpty(uid)) return false;
        var key = PeriodKey(period);
        var existing = await GetAsync($"{_rest}/exercise_logs?select=id,count&exercise_id=eq.{exerciseId}&period_key=eq.{key}");
        if (existing is null) return false;
        try
        {
            using var doc = JsonDocument.Parse(existing);
            var arr = doc.RootElement;
            if (arr.GetArrayLength() > 0)
            {
                var e0 = arr[0];
                var logId = Str(e0, "id");
                var newCount = Math.Max(0, Int(e0, "count") + delta);
                var (ok, _) = await SendAsync(HttpMethod.Patch, $"{_rest}/exercise_logs?id=eq.{logId}",
                    new Dictionary<string, object> { ["count"] = newCount }, "return=minimal");
                return ok;
            }
        }
        catch { return false; }
        // No row yet: create with the first positive step.
        var start = Math.Max(0, delta);
        var (ok2, _) = await SendAsync(HttpMethod.Post, $"{_rest}/exercise_logs",
            new Dictionary<string, object> { ["owner_id"] = uid, ["exercise_id"] = exerciseId, ["period_key"] = key, ["count"] = start },
            "return=minimal");
        return ok2;
    }

    public async Task<bool> DeleteExerciseAsync(string id)
    {
        await SendAsync(HttpMethod.Delete, $"{_rest}/exercise_logs?exercise_id=eq.{id}", null, "return=minimal");
        var (ok, _) = await SendAsync(HttpMethod.Delete, $"{_rest}/exercises?id=eq.{id}", null, "return=minimal");
        return ok;
    }

    // =====================================================================
    // Notes
    // =====================================================================

    public async Task<List<NoteRow>?> ListNotesAsync()
    {
        var body = await GetAsync($"{_rest}/notes?select=id,title,body,pinned&order=pinned.desc,updated_at.desc");
        if (body is null) return null;
        try
        {
            var list = new List<NoteRow>();
            using var doc = JsonDocument.Parse(body);
            foreach (var e in doc.RootElement.EnumerateArray())
                list.Add(new NoteRow(Str(e, "id"), NStr(e, "title") ?? "", NStr(e, "body") ?? "", Bool(e, "pinned")));
            return list;
        }
        catch { return null; }
    }

    public async Task<bool> AddNoteAsync(string title, string body)
    {
        var (ok, _) = await SendAsync(HttpMethod.Post, $"{_rest}/notes",
            new Dictionary<string, object> { ["title"] = title.Trim(), ["body"] = body }, "return=minimal");
        return ok;
    }

    public async Task<bool> UpdateNoteAsync(string id, string title, string body)
    {
        var (ok, _) = await SendAsync(HttpMethod.Patch, $"{_rest}/notes?id=eq.{id}",
            new Dictionary<string, object> { ["title"] = title.Trim(), ["body"] = body, ["updated_at"] = DateTime.UtcNow.ToString("o") },
            "return=minimal");
        return ok;
    }

    public async Task<bool> SetNotePinnedAsync(string id, bool pinned)
    {
        var (ok, _) = await SendAsync(HttpMethod.Patch, $"{_rest}/notes?id=eq.{id}",
            new Dictionary<string, object> { ["pinned"] = pinned }, "return=minimal");
        return ok;
    }

    public async Task<bool> DeleteNoteAsync(string id)
    {
        var (ok, _) = await SendAsync(HttpMethod.Delete, $"{_rest}/notes?id=eq.{id}", null, "return=minimal");
        return ok;
    }

    // =====================================================================
    // Plan blocks (one day)
    // =====================================================================

    public async Task<List<PlanRow>?> ListPlanAsync(string day)
    {
        var body = await GetAsync($"{_rest}/plan_blocks?select=id,day,start_at,end_at,title,done&day=eq.{day}&order=start_at.asc");
        if (body is null) return null;
        try
        {
            var list = new List<PlanRow>();
            using var doc = JsonDocument.Parse(body);
            foreach (var e in doc.RootElement.EnumerateArray())
                list.Add(new PlanRow(Str(e, "id"), Str(e, "day"), NStr(e, "start_at") ?? "", NStr(e, "end_at") ?? "", NStr(e, "title") ?? "", Bool(e, "done")));
            return list;
        }
        catch { return null; }
    }

    public async Task<bool> AddPlanAsync(string day, string start, string end, string title)
    {
        var (ok, _) = await SendAsync(HttpMethod.Post, $"{_rest}/plan_blocks",
            new Dictionary<string, object> { ["day"] = day, ["start_at"] = start, ["end_at"] = end, ["title"] = title.Trim() },
            "return=minimal");
        return ok;
    }

    public async Task<bool> SetPlanDoneAsync(string id, bool done)
    {
        var (ok, _) = await SendAsync(HttpMethod.Patch, $"{_rest}/plan_blocks?id=eq.{id}",
            new Dictionary<string, object> { ["done"] = done }, "return=minimal");
        return ok;
    }

    public async Task<bool> DeletePlanAsync(string id)
    {
        var (ok, _) = await SendAsync(HttpMethod.Delete, $"{_rest}/plan_blocks?id=eq.{id}", null, "return=minimal");
        return ok;
    }

    // =====================================================================
    // Sleep (one day)
    // =====================================================================

    public async Task<SleepRow?> GetSleepAsync(string day)
    {
        var body = await GetAsync($"{_rest}/sleep_logs?select=day,bedtime,wake_at,minutes,quality,note&day=eq.{day}");
        if (body is null) return null;
        try
        {
            using var doc = JsonDocument.Parse(body);
            var arr = doc.RootElement;
            if (arr.GetArrayLength() == 0) return new SleepRow(day, null, null, 0, null, "");
            var e = arr[0];
            int? q = e.TryGetProperty("quality", out var qv) && qv.ValueKind == JsonValueKind.Number ? qv.GetInt32() : null;
            return new SleepRow(day, NStr(e, "bedtime"), NStr(e, "wake_at"), Int(e, "minutes"), q, NStr(e, "note") ?? "");
        }
        catch { return null; }
    }

    public async Task<bool> SaveSleepAsync(string day, int minutes, int? quality, string note)
    {
        // Upsert by (owner_id, day): patch if a row exists, else insert.
        var existing = await GetAsync($"{_rest}/sleep_logs?select=id&day=eq.{day}");
        var fields = new Dictionary<string, object?>
        {
            ["minutes"] = Math.Clamp(minutes, 0, 1440),
            ["quality"] = quality,
            ["note"] = note,
            ["updated_at"] = DateTime.UtcNow.ToString("o"),
        };
        if (existing is not null)
        {
            try
            {
                using var doc = JsonDocument.Parse(existing);
                if (doc.RootElement.GetArrayLength() > 0)
                {
                    var id = Str(doc.RootElement[0], "id");
                    var (ok, _) = await SendAsync(HttpMethod.Patch, $"{_rest}/sleep_logs?id=eq.{id}", fields, "return=minimal");
                    return ok;
                }
            }
            catch { /* fall through to insert */ }
        }
        fields["day"] = day;
        var (ok2, _) = await SendAsync(HttpMethod.Post, $"{_rest}/sleep_logs", fields, "return=minimal");
        return ok2;
    }

    // =====================================================================
    // JSON element helpers
    // =====================================================================
    private static string Str(JsonElement e, string key) =>
        e.TryGetProperty(key, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() ?? "" : "";
    private static string? NStr(JsonElement e, string key) =>
        e.TryGetProperty(key, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
    private static bool Bool(JsonElement e, string key) =>
        e.TryGetProperty(key, out var v) && (v.ValueKind == JsonValueKind.True || v.ValueKind == JsonValueKind.False) && v.GetBoolean();
    private static int Int(JsonElement e, string key, int def = 0) =>
        e.TryGetProperty(key, out var v) && v.ValueKind == JsonValueKind.Number ? v.GetInt32() : def;

    // =====================================================================
    // HTTP
    // =====================================================================

    /// <summary>Authenticated REST call, retrying once after a token refresh
    /// on 401. Returns (success, body).</summary>
    private async Task<(bool ok, string body)> SendAsync(HttpMethod method, string url, object? json, string? prefer)
    {
        var s = AccountStore.Load();
        if (s is null) return (false, "");
        var r = await RawAsync(method, url, json, s.AccessToken, prefer);
        if (r.status == 401)
        {
            var na = await RefreshAsync();
            if (na is null) return (false, r.body);
            r = await RawAsync(method, url, json, na, prefer);
        }
        return (r.ok, r.body);
    }

    private async Task<string?> GetAsync(string url)
    {
        var (ok, body) = await SendAsync(HttpMethod.Get, url, null, null);
        return ok ? body : null;
    }

    private async Task<(bool ok, int status, string body)> RawAsync(
        HttpMethod method, string url, object? json, string access, string? prefer)
    {
        try
        {
            using var req = new HttpRequestMessage(method, url);
            req.Headers.TryAddWithoutValidation("apikey", _anon);
            req.Headers.TryAddWithoutValidation("Authorization", "Bearer " + access);
            if (prefer is not null) req.Headers.TryAddWithoutValidation("Prefer", prefer);
            if (json is not null)
                req.Content = new StringContent(JsonSerializer.Serialize(json), Encoding.UTF8, "application/json");
            using var resp = await _http.SendAsync(req);
            var body = await resp.Content.ReadAsStringAsync();
            return (resp.IsSuccessStatusCode, (int)resp.StatusCode, body);
        }
        catch (Exception ex)
        {
            _log.Warn($"Account request failed: {ex.Message}");
            return (false, 0, "");
        }
    }

    // =====================================================================
    // Analytics reads (owner JWT): all of the account's devices and their
    // usage, so the app can show the same multi-device analytics the
    // dashboard does. RLS limits every row to the signed-in owner.
    // =====================================================================

    /// <summary>All devices on this account (id, name, platform).</summary>
    public async Task<List<DeviceInfo>> ListDevicesAsync()
    {
        var body = await GetAsync($"{_rest}/devices?select=id,name,platform&order=created_at.asc");
        var list = new List<DeviceInfo>();
        if (body is null) return list;
        try
        {
            using var doc = JsonDocument.Parse(body);
            foreach (var e in doc.RootElement.EnumerateArray())
            {
                var id = e.TryGetProperty("id", out var i) ? i.GetString() : null;
                if (string.IsNullOrEmpty(id)) continue;
                var name = e.TryGetProperty("name", out var n) && n.ValueKind == JsonValueKind.String
                    ? n.GetString()! : "جهاز";
                var plat = e.TryGetProperty("platform", out var p) && p.ValueKind == JsonValueKind.String
                    ? p.GetString()! : "";
                list.Add(new DeviceInfo(id!, name, plat));
            }
        }
        catch (Exception ex) { _log.Warn($"Devices parse failed: {ex.Message}"); }
        return list;
    }

    /// <summary>Usage rows from <paramref name="sinceDay"/> (YYYY-MM-DD)
    /// onward, across all of the account's devices.</summary>
    public async Task<List<UsageRow>> UsageSinceAsync(string sinceDay)
    {
        var body = await GetAsync(
            $"{_rest}/usage_daily?select=device_id,day,app_key,app_label,seconds&day=gte.{sinceDay}&limit=20000");
        var list = new List<UsageRow>();
        if (body is null) return list;
        try
        {
            using var doc = JsonDocument.Parse(body);
            foreach (var e in doc.RootElement.EnumerateArray())
            {
                var dev = e.TryGetProperty("device_id", out var d) ? d.GetString() : null;
                var day = e.TryGetProperty("day", out var dy) ? dy.GetString() : null;
                var key = e.TryGetProperty("app_key", out var k) ? k.GetString() : null;
                if (string.IsNullOrEmpty(dev) || string.IsNullOrEmpty(day) || string.IsNullOrEmpty(key)) continue;
                var label = e.TryGetProperty("app_label", out var l) && l.ValueKind == JsonValueKind.String
                    ? l.GetString()! : key!;
                long secs = 0;
                if (e.TryGetProperty("seconds", out var s) && s.ValueKind == JsonValueKind.Number)
                    secs = s.GetInt64();
                list.Add(new UsageRow(dev!, day!, key!, label, secs));
            }
        }
        catch (Exception ex) { _log.Warn($"Usage parse failed: {ex.Message}"); }
        return list;
    }

    /// <summary>Real program icons (app_key → base64 PNG). When several
    /// devices sent the same key, the last one wins — they look the same.</summary>
    public async Task<Dictionary<string, string>> AppIconsAsync()
    {
        var map = new Dictionary<string, string>();
        var body = await GetAsync($"{_rest}/app_icons?select=app_key,png&limit=8000");
        if (body is null) return map;
        try
        {
            using var doc = JsonDocument.Parse(body);
            foreach (var e in doc.RootElement.EnumerateArray())
            {
                var key = e.TryGetProperty("app_key", out var k) ? k.GetString() : null;
                var png = e.TryGetProperty("png", out var p) ? p.GetString() : null;
                if (!string.IsNullOrEmpty(key) && !string.IsNullOrEmpty(png)) map[key!] = png!;
            }
        }
        catch (Exception ex) { _log.Warn($"Icons parse failed: {ex.Message}"); }
        return map;
    }

    private async Task<(bool ok, string body)> PostAsync(string url, object json, string? bearer)
    {
        try
        {
            using var req = new HttpRequestMessage(HttpMethod.Post, url);
            req.Headers.TryAddWithoutValidation("apikey", _anon);
            if (bearer is not null) req.Headers.TryAddWithoutValidation("Authorization", "Bearer " + bearer);
            req.Content = new StringContent(JsonSerializer.Serialize(json), Encoding.UTF8, "application/json");
            using var resp = await _http.SendAsync(req);
            var body = await resp.Content.ReadAsStringAsync();
            return (resp.IsSuccessStatusCode, body);
        }
        catch (Exception ex)
        {
            _log.Warn($"Account auth request failed: {ex.Message}");
            return (false, "");
        }
    }
}
