using System;

namespace ControlMe.Agent.Core;

/// <summary>
/// Decides how many seconds of screen time pass between two looks at the
/// foreground window. No Windows calls in here, so it can be tested on any
/// machine (tests/windows).
///
/// The owner's rule: time counts as long as the computer is open, whether
/// or not the mouse moves. It stops when the screen is off, the computer is
/// locked or asleep. It also uses the real time that passed
/// instead of assuming a fixed step, and drops long gaps (sleep, a frozen
/// machine) instead of counting them.
/// </summary>
public sealed class UsageClock
{
    /// <summary>Somebody touched it this recently: they are there.</summary>
    public const long IdleLimitMs = 2 * 60_000;
    public const long MaxStepMs = 10_000;

    private long _lastTick = -1;
    private long _carryMs;

    /// <summary>Whole seconds to add now. <paramref name="tickMs"/> is a
    /// clock that only moves forward.</summary>
    public int Advance(long tickMs, bool open, bool locked)
    {
        var last = _lastTick;
        _lastTick = tickMs;
        if (last < 0) return 0;
        var step = tickMs - last;
        if (step <= 0 || step > MaxStepMs) return 0;
        if (locked || !open) return 0;
        _carryMs += step;
        var seconds = (int)(_carryMs / 1000);
        _carryMs %= 1000;
        return seconds;
    }

    public const string Me = "controlme.agent.exe";

    public static bool IsLockScreen(string exe) => exe is "lockapp.exe" or "logonui.exe" || exe.EndsWith(".scr.exe");

    /// <summary>Windows' own screens: being on them is not using a program.</summary>
    public static bool IsSystemSurface(string exe) => exe switch
    {
        "lockapp.exe" or "logonui.exe" or "searchhost.exe" or "searchapp.exe" or
        "startmenuexperiencehost.exe" or "shellexperiencehost.exe" or
        "textinputhost.exe" => true,
        _ => false,
    };
}
