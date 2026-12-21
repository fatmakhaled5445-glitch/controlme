using System;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace ControlMe.Agent.Core;

/// <summary>
/// The OPTIONAL personal-account session (email sign-in for the productivity
/// tabs: tasks, habits, notes, plan, sleep). Completely separate from the
/// device-control token (DeviceTokenStore): this holds the owner's own
/// Supabase Auth session so PostgREST RLS (owner_id = auth.uid()) limits it
/// to their own rows, and it never touches command-engine. Stored encrypted
/// with DPAPI (CurrentUser) under %LocalAppData%\ControlMe\account.bin, so
/// the refresh token is treated like a password at rest and cleared on sign
/// out.
/// </summary>
public static class AccountStore
{
    public sealed class Session
    {
        public string AccessToken { get; set; } = string.Empty;
        public string RefreshToken { get; set; } = string.Empty;
        public string Email { get; set; } = string.Empty;
        public string UserId { get; set; } = string.Empty;
    }

    private static readonly string Dir = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "ControlMe");
    private static readonly string Path_ = Path.Combine(Dir, "account.bin");

    public static Session? Load()
    {
        try
        {
            if (!File.Exists(Path_)) return null;
            var plain = ProtectedData.Unprotect(
                File.ReadAllBytes(Path_), null, DataProtectionScope.CurrentUser);
            var s = JsonSerializer.Deserialize<Session>(Encoding.UTF8.GetString(plain));
            return string.IsNullOrWhiteSpace(s?.RefreshToken) ? null : s;
        }
        catch
        {
            // Corrupt / foreign DPAPI blob: treat as signed out.
            return null;
        }
    }

    public static bool IsSignedIn => Load() is not null;

    public static void Save(Session s)
    {
        Directory.CreateDirectory(Dir);
        var cipher = ProtectedData.Protect(
            Encoding.UTF8.GetBytes(JsonSerializer.Serialize(s)), null, DataProtectionScope.CurrentUser);
        File.WriteAllBytes(Path_, cipher);
    }

    public static void Clear()
    {
        try { if (File.Exists(Path_)) File.Delete(Path_); }
        catch { /* best effort */ }
    }
}
