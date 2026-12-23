// Run: dotnet run --project tests/windows
using ControlMe.Agent.Core;


var failed = 0;
void Check(string name, long got, long want)
{
    if (got == want) Console.WriteLine($"ok   {name}");
    else { failed++; Console.WriteLine($"FAIL {name}: got {got}, want {want}"); }
}
// One look every stepMs for totalMs; idle and the rest depend on the time.
long Run(long totalMs, long stepMs, Func<long, long> idle, Func<long, bool>? video = null, Func<long, bool>? locked = null)
{
    var c = new UsageClock(); long sum = 0;
    for (long t = 0; t <= totalMs; t += stepMs)
        sum += c.Advance(1_000_000 + t, idle(t), video?.Invoke(t) ?? false, locked?.Invoke(t) ?? false);
    return sum;
}
const long Min = 60_000;
Check("an hour of real use", Run(60 * Min, 3000, _ => 500), 3600);
Check("late timer still adds up", Run(3150L * 400, 3150, _ => 0), 1260);
Check("walked away for 58 min: only the first 2 count", Run(60 * Min, 3000, t => t), 117);
Check("video with no input keeps counting", Run(60 * Min, 3000, t => t, _ => true), 3600);
Check("locked", Run(60 * Min, 3000, _ => 0, null, _ => true), 0);
var c2 = new UsageClock(); c2.Advance(0, 0, false, false);
Check("laptop slept 8 hours", c2.Advance(8 * 60 * Min, 0, false, false), 0);
Check("and goes on after waking", c2.Advance(8 * 60 * Min + 3000, 0, false, false), 3);
Check("lock screen is not an app", UsageClock.IsSystemSurface("lockapp.exe") ? 1 : 0, 1);
Check("chrome is an app", UsageClock.IsSystemSurface("chrome.exe") ? 1 : 0, 0);

// ---- a computer whose own clock is wrong ----
const long Hr = 60 * Min, Real = 1_798_000_000_000;
var w = new WallClock(0, Real - Hr);
Check("not checked yet: wait", w.Settled(Real - 17 * Hr, 5_000) ? 1 : 0, 0);
Check("clock before the last good time: keep waiting", w.Settled(Real - 17 * Hr, 10 * Min) ? 1 : 0, 0);
Check("no internet but a sane clock: use it", w.Settled(Real, 3 * Min) ? 1 : 0, 1);
w.Learn(Real, Real - 17 * Hr, 10_000);
Check("17 hours behind: the server's time counts", w.Now(Real - 17 * Hr, 10_000), Real);
Check("and goes on by itself", w.Now(Real - 17 * Hr, 10_000 + Hr), Real + Hr);
Check("Windows puts its clock right: nothing jumps", w.Now(Real + 2 * Hr, 10_000 + 2 * Hr), Real + 2 * Hr);
w = new WallClock(0, 0); w.Learn(Real, Real + 20_000, 0);
Check("20 seconds off: the computer's clock is fine", w.Now(Real + 20_000, 0), Real + 20_000);
Check("clock moved back by hand: not believed", w.Now(Real - 5 * Hr, 60_000), Real + 80_000);

// ---- the alarm clock ----
const string One = "{\"id\":\"a\",\"hour\":7,\"minute\":0,\"days\":[],\"snooze\":1,\"on_pc\":true,\"enabled\":true}";
string Al(string days, string more = "\"on_pc\":true,\"enabled\":true") => "[{\"id\":\"a\",\"hour\":7,\"minute\":0,\"days\":[" + days + "],\"snooze\":1," + more + "}]";
var tue = new DateTime(2026, 12, 22);
AlarmClock Clock(string list, DateTime start, Dictionary<string, string>? store = null)
{
    var d = store ?? new Dictionary<string, string>();
    var c = new AlarmClock(k => d.GetValueOrDefault(k, ""), (k, v) => d[k] = v, start); c.FromApp(list, false); return c;
}
int Rings(AlarmClock c, DateTime from, int seconds, int step = 1) { var n = 0; for (var i = 0; i <= seconds; i += step) if (c.Due(from.AddSeconds(i)) is not null) n++; return n; }
Check("rings once at 7:00", Rings(Clock(Al(""), tue.AddHours(6.9)), tue.AddHours(6.9), 1800), 1);
Check("Tuesday alarm rings on Tuesday", Rings(Clock(Al("2"), tue.AddHours(6.9)), tue.AddHours(6.9), 1800), 1);
Check("Monday alarm stays quiet on Tuesday", Rings(Clock(Al("1"), tue.AddHours(6.9)), tue.AddHours(6.9), 1800), 0);
Check("switched off", Rings(Clock(Al("", "\"on_pc\":true,\"enabled\":false"), tue.AddHours(6.9)), tue.AddHours(6.9), 1800), 0);
Check("phone only", Rings(Clock(Al("", "\"on_pc\":false,\"enabled\":true"), tue.AddHours(6.9)), tue.AddHours(6.9), 1800), 0);
var sleepy = Clock(Al(""), tue.AddHours(1)); Check("woke 10 min late: rings", sleepy.Due(tue.AddHours(7).AddMinutes(10)) is not null ? 1 : 0, 1);
sleepy = Clock(Al(""), tue.AddHours(1)); Check("woke 3 hours late: too late", sleepy.Due(tue.AddHours(10)) is not null ? 1 : 0, 0);
var sn = Clock(Al(""), tue.AddHours(6.9)); sn.Due(tue.AddHours(7)); sn.Snooze(One, 0, tue.AddHours(7));
Check("snooze: quiet for 5 minutes", Rings(sn, tue.AddHours(7).AddSeconds(1), 298), 0); var again = sn.Due(tue.AddHours(7).AddMinutes(5)); Check("then rings with none left", again?.Snoozes ?? -1, 0);
sn.Stopped(One); Check("a one-time alarm does not ring tomorrow", Rings(sn, tue.AddDays(1).AddHours(6.9), 1800), 0);
sn.ForgetFired(new[] { "a" }); Check("unless switched on again", Rings(sn, tue.AddDays(2).AddHours(6.9), 1800), 1);
var store1 = new Dictionary<string, string>(); var srv = Clock("[]", tue, store1); srv.FromApp(Al(""), true); srv.FromServer("[]"); Check("the server's older list does not win", store1["alarms"].Length > 5 ? 1 : 0, 1); srv.FromApp(Al(""), false); srv.FromServer("[]"); Check("then the server's list counts", store1["alarms"].Length, 2);
Check("a broken list does not crash", Clock("{oops", tue).Due(tue.AddHours(7)) is null ? 1 : 0, 1);
// ---- locks ----
AppRule Rule(string schedule) => System.Text.Json.JsonSerializer.Deserialize<AppRule>("{\"app_id\":\"chrome.exe\",\"action\":\"block\",\"schedule\":" + schedule + "}")!;
var night = Rule("{\"start\":\"23:00\",\"end\":\"07:00\"}");
Check("night lock at 23:30", night.IsActiveAt(tue.AddHours(23.5)) ? 1 : 0, 1); Check("open at noon", night.IsActiveAt(tue.AddHours(12)) ? 1 : 0, 0);
Check("opens at 7 tomorrow", (long)(night.OpensAt(tue.AddHours(23.5))!.Value - tue).TotalHours, 31);
var hour = Rule("{\"until\":\"" + DateTimeOffset.Now.AddHours(1).ToString("o") + "\"}");
Check("for an hour: locked now", hour.IsActiveNow ? 1 : 0, 1); Check("open after it", hour.IsActiveAt(DateTime.Now.AddMinutes(61)) ? 1 : 0, 0);
Check("for good: no opening time", Rule("null").OpensAt(tue) is null ? 1 : 0, 1);
// ---- sites ----
void Same(string what, string? got, string? want) => Check(what + $" ({got ?? "-"})", got == want ? 1 : 0, 1);
Same("full address", SiteNames.Of("https://www.YouTube.com/watch?v=1"), "youtube.com"); Same("as Chrome shows it", SiteNames.Of("web.whatsapp.com"), "web.whatsapp.com"); Same("with a port and a name", SiteNames.Of("http://a:b@m.shop.co.il:8080/x"), "shop.co.il"); Same("Arabic address", SiteNames.Of("\u200eموقع.مصر/صفحة"), "موقع.مصر");
Same("a search is not a site", SiteNames.Of("best shoes 2.5 size"), null); Same("nor a browser page", SiteNames.Of("chrome://settings"), null); Same("nor a number", SiteNames.Of("3.14"), null); Same("nor empty", SiteNames.Of(""), null);
Same("Chrome title", SiteNames.Page("(3) Lo-fi mix - YouTube - Google Chrome"), "Lo-fi mix - YouTube"); Same("Edge title", SiteNames.Page("Inbox and 5 more pages - Personal - Microsoft\u200b Edge"), "Inbox"); Same("Firefox title", SiteNames.Page("Home — Mozilla Firefox"), "Home");
Check("private window noticed", SiteNames.IsPrivate("New Tab - Google Chrome (Incognito)") ? 1 : 0, 1); Check("a normal one is not", SiteNames.IsPrivate("YouTube - Google Chrome") ? 1 : 0, 0);
Console.WriteLine(failed == 0 ? "all passed" : $"{failed} failed");
return failed == 0 ? 0 : 1;
