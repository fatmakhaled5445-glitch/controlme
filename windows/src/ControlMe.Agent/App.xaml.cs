using System;
using System.IO;
using System.Windows;

namespace ControlMe.Agent;

public partial class App : System.Windows.Application
{
    /// <summary>The four themes the user can pick (same keys, different colors).</summary>
    public static readonly string[] Themes = { "Light", "Dark", "RedLight", "RedDark" };

    public static string CurrentTheme { get; private set; } = "Light";

    private static string ThemeFile => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "ControlMe", "theme.txt");

    /// <summary>Read the saved theme preference (defaults to Light).</summary>
    public static string LoadThemePref()
    {
        try { var t = File.ReadAllText(ThemeFile).Trim(); if (Array.IndexOf(Themes, t) >= 0) return t; }
        catch { /* no preference yet */ }
        return "Light";
    }

    /// <summary>Swap the active theme dictionary at runtime and remember it.</summary>
    public static void ApplyTheme(string key)
    {
        if (Array.IndexOf(Themes, key) < 0) key = "Light";
        CurrentTheme = key;
        var dict = new ResourceDictionary { Source = new Uri($"Themes/{key}.xaml", UriKind.Relative) };
        var merged = Current.Resources.MergedDictionaries;
        if (merged.Count > 0) merged[0] = dict; else merged.Add(dict);
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(ThemeFile)!);
            File.WriteAllText(ThemeFile, key);
        }
        catch { /* persistence is best-effort */ }
    }

    protected override void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);
        // The tray icon owns the lifetime: closing the window minimises
        // to tray (MainWindow.OnClosing); only the tray's "إنهاء" exits.
        ShutdownMode = ShutdownMode.OnExplicitShutdown;
    }
}
