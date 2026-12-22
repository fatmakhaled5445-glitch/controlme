using System;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace ControlMe.Agent.Core;

/// <summary>The signed-in account, exactly as the screens wrote it (JSON),
/// encrypted for this Windows user. Separate from the device's own token.</summary>
public static class AccountStore
{
    private static readonly string FilePath = Path.Combine(AppFolder.Path, "account.bin");

    public static string Load()
    {
        try
        {
            if (!File.Exists(FilePath)) return "";
            var text = Encoding.UTF8.GetString(ProtectedData.Unprotect(
                File.ReadAllBytes(FilePath), null, DataProtectionScope.CurrentUser));
            // Written by versions before 3.0 in another shape: translate once.
            using var doc = JsonDocument.Parse(text);
            if (!doc.RootElement.TryGetProperty("RefreshToken", out var r)) return text;
            string Get(string n) => doc.RootElement.TryGetProperty(n, out var v) ? v.GetString() ?? "" : "";
            return JsonSerializer.Serialize(new { access = Get("AccessToken"), refresh = r.GetString(), email = Get("Email") });
        }
        catch { return ""; } // unreadable = signed out
    }

    public static void Save(string session)
    {
        if (string.IsNullOrWhiteSpace(session)) { try { File.Delete(FilePath); } catch { } return; }
        Directory.CreateDirectory(AppFolder.Path);
        File.WriteAllBytes(FilePath, ProtectedData.Protect(Encoding.UTF8.GetBytes(session), null, DataProtectionScope.CurrentUser));
    }
}

public static class AppFolder
{
    public static readonly string Path = System.IO.Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "ControlMe");
}

/// <summary>Small remembered facts (which device this is, who holds the lock…).</summary>
public static class LocalState
{
    private static readonly object Gate = new();
    private static string FilePath => System.IO.Path.Combine(AppFolder.Path, "state.json");
    private static System.Collections.Generic.Dictionary<string, string>? _all;

    private static System.Collections.Generic.Dictionary<string, string> All()
    {
        if (_all is not null) return _all;
        try { _all = JsonSerializer.Deserialize<System.Collections.Generic.Dictionary<string, string>>(File.ReadAllText(FilePath)); } catch { }
        return _all ??= new();
    }
    public static string Get(string key) { lock (Gate) return All().TryGetValue(key, out var v) ? v : ""; }
    public static void Set(string key, string value)
    {
        lock (Gate)
        {
            if (All().TryGetValue(key, out var old) && old == value) return;
            All()[key] = value;
            try { Directory.CreateDirectory(AppFolder.Path); File.WriteAllText(FilePath, JsonSerializer.Serialize(_all)); } catch { }
        }
    }

    /// <summary>Does another person hold the lock right now?</summary>
    public static bool PartnerActive()
    {
        try
        {
            using var d = JsonDocument.Parse(Get("partner"));
            if (d.RootElement.ValueKind != JsonValueKind.Object) return false;
            return !d.RootElement.TryGetProperty("ends_at", out var e) || e.ValueKind != JsonValueKind.String
                || DateTimeOffset.Parse(e.GetString()!) > DateTimeOffset.UtcNow;
        }
        catch { return false; }
    }
}
