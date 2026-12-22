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
Console.WriteLine(failed == 0 ? "all passed" : $"{failed} failed");
return failed == 0 ? 0 : 1;
