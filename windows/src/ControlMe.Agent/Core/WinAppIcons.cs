using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;

namespace ControlMe.Agent.Core;

/// <summary>
/// Extracts a program's icon from its executable as a small base64 PNG, so
/// the analytics (dashboard + this app) can show the real icon next to the
/// program's screen time instead of a coloured letter. Cosmetic only.
/// </summary>
public static class WinAppIcons
{
    /// <summary>Base64 PNG of the executable's associated icon, or null if it
    /// cannot be read (access denied, missing file, …).</summary>
    public static string? PngFor(string exePath)
    {
        try
        {
            if (string.IsNullOrWhiteSpace(exePath) || !File.Exists(exePath)) return null;
            using var icon = Icon.ExtractAssociatedIcon(exePath);
            if (icon is null) return null;
            using var bmp = icon.ToBitmap();
            using var ms = new MemoryStream();
            bmp.Save(ms, ImageFormat.Png);
            return Convert.ToBase64String(ms.ToArray());
        }
        catch
        {
            return null;
        }
    }
}
