using System;
using System.Linq;
using System.Text.RegularExpressions;

namespace ControlMe.Agent.Core;

/// <summary>
/// Turns what a browser shows into a site and a page name. No Windows calls,
/// so it is tested in tests/windows. The phone has the same rule in SiteName.kt.
/// </summary>
public static class SiteNames
{
    private static readonly string[] Browsers =
        { "chrome.exe", "msedge.exe", "firefox.exe", "brave.exe", "opera.exe", "opera_gx.exe", "vivaldi.exe", "chromium.exe", "arc.exe", "yandex.exe", "browser.exe" };
    private static readonly Regex Host = new(@"^([\p{L}\p{N}_-]+\.)+\p{L}[\p{L}\p{N}-]+$", RegexOptions.Compiled);
    private static readonly Regex Scheme = new(@"^([a-z][a-z0-9+.-]*)://", RegexOptions.Compiled | RegexOptions.IgnoreCase);
    private static readonly Regex Private = new(@"incognito|inprivate|private browsing|private window|متخف|تصفح خاص|التصفح الخاص", RegexOptions.Compiled | RegexOptions.IgnoreCase);
    private static readonly Regex Tail = new(@"\s[-–—]\s(Google Chrome|Chromium|Microsoft\W*Edge|Mozilla Firefox|Firefox|Brave|Opera( GX)?|Vivaldi|Arc)\b.*$", RegexOptions.Compiled);
    private static readonly Regex Profile = new(@"\s[-–—]\s(Personal|Work|شخصي|العمل|Profile \d+|ملف التعريف \d+|الملف الشخصي \d+)$", RegexOptions.Compiled);
    private static readonly Regex More = new(@"\s(and \d+ more pages?|و\s?\d+ (من )?(الصفحات|صفحات|صفحة).*)$", RegexOptions.Compiled);
    private static readonly Regex Count = new(@"^\(\d+\+?\)\s+", RegexOptions.Compiled);

    public static bool IsBrowser(string exe) => Browsers.Contains(exe);
    public static bool IsPrivate(string? windowName) => windowName is not null && Private.IsMatch(windowName);

    /// <summary>"https://www.YouTube.com/watch?v=1" -> "youtube.com"; anything that is not a web address -> null.</summary>
    public static string? Of(string? text)
    {
        if (text is null) return null;
        var s = text.Trim().Trim('\u200e', '\u200f', '\u202a', '\u202b', '\u202c', '\u2066', '\u2067', '\u2068', '\u2069');
        var m = Scheme.Match(s);
        if (m.Success)
        {
            if (m.Groups[1].Value.ToLowerInvariant() is not ("http" or "https")) return null;
            s = s[m.Length..];
        }
        s = s.Split('/', '?', '#')[0];
        s = s[(s.LastIndexOf('@') + 1)..].Split(':')[0].ToLowerInvariant();
        if (s.Length > 120 || !Host.IsMatch(s)) return null;
        if (s.StartsWith("www.")) s = s[4..];
        return s.StartsWith("m.") ? s[2..] : s;
    }

    /// <summary>The window title without the browser's own words.</summary>
    public static string Page(string title)
    {
        var s = Tail.Replace(title.Replace("\u200b", "").Replace('\u00a0', ' '), "");
        s = Profile.Replace(s, ""); s = More.Replace(s, ""); s = Count.Replace(s, "").Trim();
        return s.Length > 140 ? s[..140] : s;
    }
}
