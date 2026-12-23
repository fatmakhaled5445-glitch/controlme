using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows.Automation;

namespace ControlMe.Agent.Core;

/// <summary>
/// Which sites and files were open, for «التحليلات». Kept in a file on this
/// computer for 30 days and never uploaded: not to the server, not to the
/// person who locks programs. Private browser windows are skipped.
/// </summary>
public sealed class SiteLog
{
    private const int KeepDays = 30;

    public sealed class Item { public double S { get; set; } public int V { get; set; } public Dictionary<string, double> P { get; set; } = new(); }

    private readonly string _path = Path.Combine(AppFolder.Path, "sites.json");
    private readonly object _lock = new();
    private readonly Dictionary<string, Dictionary<string, Item>> _days; // day -> "exe\nsite"
    private bool _dirty;
    private string _last = "";

    // The browser window looked at last.
    private IntPtr _hwnd;
    private AutomationElement? _bar;
    private string? _site;
    private bool _private;
    private int _reading;

    public SiteLog()
    {
        try { _days = JsonSerializer.Deserialize<Dictionary<string, Dictionary<string, Item>>>(File.ReadAllText(_path)) ?? new(); }
        catch { _days = new(); }
    }

    public static bool On { get => LocalState.Get("sites_off") != "1"; set => LocalState.Set("sites_off", value ? "0" : "1"); }

    /// <summary>One look at the program in front, <paramref name="seconds"/> after the last.</summary>
    public void Look(IntPtr hwnd, string exe, string label, string title, int seconds)
    {
        if (!On || !Wall.Settled) { _last = ""; return; }
        var site = "";
        if (SiteNames.IsBrowser(exe))
        {
            if (hwnd != _hwnd) lock (_lock) { _hwnd = hwnd; _bar = null; _site = null; _private = false; }
            // Asking another program can hang; never let it hold up the clock.
            if (System.Threading.Interlocked.CompareExchange(ref _reading, 1, 0) == 0)
                try { Task.Run(() => { try { Read(hwnd); } finally { System.Threading.Interlocked.Exchange(ref _reading, 0); } }).Wait(900); } catch { }
            lock (_lock) { if (_private || _site is null || SiteNames.IsPrivate(title)) { _last = ""; return; } site = _site; }
            title = SiteNames.Page(title);
        }
        else
        {
            title = title.Trim(); if (title.Length > 140) title = title[..140];
            if (title.Length == 0 || title == label) { _last = exe; return; }
        }
        lock (_lock)
        {
            var day = Wall.Now.ToString("yyyy-MM-dd");
            if (!_days.TryGetValue(day, out var d)) _days[day] = d = new();
            var key = exe + "\n" + site;
            if (!d.TryGetValue(key, out var it)) { if (d.Count >= 400) return; d[key] = it = new(); }
            it.S += seconds;
            if (_last != key) { it.V++; _last = key; }
            if (title.Length > 0 && (it.P.ContainsKey(title) || it.P.Count < 100)) it.P[title] = it.P.GetValueOrDefault(title) + seconds;
            _dirty = true;
        }
    }

    /// <summary>Reads the address bar of a browser window.</summary>
    private void Read(IntPtr hwnd)
    {
        try
        {
            AutomationElement? bar; lock (_lock) bar = _bar;
            if (bar is null)
            {
                var window = AutomationElement.FromHandle(hwnd);
                var hidden = SiteNames.IsPrivate(window.Current.Name);
                bar = FindBar(window);
                lock (_lock) { if (_hwnd != hwnd) return; _private = hidden; _bar = bar; }
                if (bar is null) return; // full screen: still the same site
            }
            // Typing in it: not a site yet, so still the one before.
            if (bar.Current.HasKeyboardFocus) return;
            var text = ((ValuePattern)bar.GetCurrentPattern(ValuePattern.Pattern)).Current.Value;
            lock (_lock) if (_hwnd == hwnd) _site = SiteNames.Of(text);
        }
        catch { lock (_lock) if (_hwnd == hwnd) _bar = null; } // the bar was redrawn: look again next time
    }

    /// <summary>First text box of the browser's own frame. Never goes into the page itself.</summary>
    private static AutomationElement? FindBar(AutomationElement window)
    {
        var walk = TreeWalker.ControlViewWalker; var queue = new Queue<AutomationElement>(); queue.Enqueue(window);
        for (var seen = 0; queue.Count > 0 && seen < 400; seen++)
        {
            var e = queue.Dequeue();
            var type = e.Current.ControlType;
            if (type == ControlType.Document) continue;
            if (type == ControlType.Edit && e.TryGetCurrentPattern(ValuePattern.Pattern, out _)) return e;
            for (var c = walk.GetFirstChild(e); c is not null; c = walk.GetNextSibling(c)) queue.Enqueue(c);
        }
        return null;
    }

    public object Days(int count)
    {
        lock (_lock)
            return Enumerable.Range(0, Math.Clamp(count, 1, KeepDays)).Select(i => Wall.Now.Date.AddDays(-i).ToString("yyyy-MM-dd")).Where(_days.ContainsKey).Select(day => new
            {
                day,
                items = _days[day].Select(x => new
                {
                    app = x.Key.Split('\n')[0], site = x.Key.Split('\n')[1], seconds = (long)x.Value.S, visits = x.Value.V,
                    pages = x.Value.P.Select(p => new { t = p.Key, s = (long)p.Value }).ToList(),
                }).ToList(),
            }).ToList();
    }

    public void Clear() { lock (_lock) { _days.Clear(); _last = ""; _dirty = false; try { File.Delete(_path); } catch { } } }

    public void Save()
    {
        lock (_lock)
        {
            if (!_dirty) return;
            var oldest = Wall.Now.Date.AddDays(-KeepDays).ToString("yyyy-MM-dd");
            foreach (var k in _days.Keys.Where(k => string.CompareOrdinal(k, oldest) < 0).ToList()) _days.Remove(k);
            try { Directory.CreateDirectory(AppFolder.Path); File.WriteAllText(_path + ".new", JsonSerializer.Serialize(_days)); File.Move(_path + ".new", _path, true); _dirty = false; } catch { }
        }
    }
}
