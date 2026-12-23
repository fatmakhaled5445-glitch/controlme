using System;

namespace ControlMe.Agent.Core;

/// <summary>
/// What time it really is. Some computers have a clock that is wrong or jumps back (a flat
/// battery on the board, a program that sets it); use was
/// then written under the wrong hours, twice. The server says the time with
/// every answer, and between answers a counter that only moves forward
/// carries it on. No Windows calls in here: tests/windows runs it.
/// </summary>
public sealed class WallClock
{
    /// <summary>A clock this close to the server's is right.</summary>
    public const long CloseMs = 90_000;
    /// <summary>With no internet, how long to wait before trusting the computer.</summary>
    public const long PatienceMs = 3 * 60_000;

    private readonly object _gate = new();
    private readonly long _start, _lastGood;
    private bool _known;
    private long _base; // the time when the counter was at zero

    /// <param name="lastGoodMs">The latest time ever known to be right: a clock before it is wrong.</param>
    public WallClock(long tick, long lastGoodMs) { _start = tick; _lastGood = lastGoodMs; }

    public void Learn(long serverMs, long systemMs, long tick)
    {
        lock (_gate)
        {
            var at = (Math.Abs(serverMs - systemMs) <= CloseMs ? systemMs : serverMs) - tick;
            // The server speaks in whole seconds: do not wobble with it.
            if (!_known || Math.Abs(at - _base) > 3_000) _base = at;
            _known = true;
        }
    }

    public long Now(long systemMs, long tick) { lock (_gate) return _known ? _base + tick : systemMs; }

    /// <summary>Is the time good enough to write things down under it?</summary>
    public bool Settled(long systemMs, long tick)
    { lock (_gate) return _known || (tick - _start >= PatienceMs && systemMs >= _lastGood - CloseMs); }

    public bool Known { get { lock (_gate) return _known; } }
}

/// <summary>The one clock the whole program reads.</summary>
public static class Wall
{
    private static WallClock _clock = new(Environment.TickCount64, 0);
    private static Action<string>? _keep;
    private static long _keptAt = long.MinValue / 2;

    private static long Pc => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

    public static void Start(string lastGood, Action<string> keep)
    { _clock = new(Environment.TickCount64, long.TryParse(lastGood, out var v) ? v : 0); _keep = keep; }

    public static void Learn(DateTimeOffset server)
    {
        var tick = Environment.TickCount64;
        _clock.Learn(server.ToUnixTimeMilliseconds(), Pc, tick);
        if (tick - _keptAt < 60_000) return;
        _keptAt = tick;
        _keep?.Invoke(NowMs.ToString());
    }

    public static long NowMs => _clock.Now(Pc, Environment.TickCount64);
    public static bool Settled => _clock.Settled(Pc, Environment.TickCount64);
    /// <summary>How far this computer's clock is behind (ms).</summary>
    public static long OffsetMs => NowMs - Pc;
    public static DateTimeOffset UtcNow => DateTimeOffset.FromUnixTimeMilliseconds(NowMs);
    /// <summary>Local time, like DateTime.Now.</summary>
    public static DateTime Now => UtcNow.LocalDateTime;
}
