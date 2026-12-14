using System;
using System.IO;
using System.Security.Cryptography;
using System.Text;

namespace ControlMe.Agent.Core;

/// <summary>
/// Stores this device's ControlMe token (Option B) encrypted with DPAPI
/// (CurrentUser scope) under %LocalAppData%\ControlMe. The token is
/// pasted once into the status window on this device — it never travels
/// through chat and never sits in appsettings.json. Whoever holds the
/// token can act as this device (poll/ack/heartbeat) until the owner
/// revokes it in the Dashboard, so it is treated like a password:
/// DPAPI at rest, cleared on unlink.
/// </summary>
public static class DeviceTokenStore
{
    private static readonly string Dir = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "ControlMe");
    private static readonly string TokenPath = Path.Combine(Dir, "device-token.bin");

    /// <summary>The saved token, or the CONTROLME_DEVICE_TOKEN env var
    /// (service installs), or null when this device is not linked yet.</summary>
    public static string? Load()
    {
        var env = Environment.GetEnvironmentVariable("CONTROLME_DEVICE_TOKEN");
        if (!string.IsNullOrWhiteSpace(env)) return env.Trim();
        try
        {
            if (!File.Exists(TokenPath)) return null;
            var plain = ProtectedData.Unprotect(
                File.ReadAllBytes(TokenPath), null, DataProtectionScope.CurrentUser);
            var token = Encoding.UTF8.GetString(plain).Trim();
            return token.Length > 0 ? token : null;
        }
        catch
        {
            // Corrupt/foreign DPAPI blob: treat as not linked rather
            // than crashing; the status window asks for the token again.
            return null;
        }
    }

    public static bool HasToken => Load() is not null;

    public static void Save(string token)
    {
        Directory.CreateDirectory(Dir);
        var cipher = ProtectedData.Protect(
            Encoding.UTF8.GetBytes(token.Trim()), null, DataProtectionScope.CurrentUser);
        File.WriteAllBytes(TokenPath, cipher);
    }

    public static void Clear()
    {
        try { if (File.Exists(TokenPath)) File.Delete(TokenPath); }
        catch { /* best effort */ }
    }
}
