using System;
using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Threading.Tasks;

namespace ControlMe.Agent.Core;

/// <summary>Updates the app from its own GitHub release: downloads the
/// installer, compares it with the fingerprint GitHub publishes for it, and
/// runs it quietly. The installer closes this copy and opens the new one.</summary>
public static class Updater
{
    private const string From = "https://github.com/fatmakhaled5445-glitch/controlme/releases/download/";
    private static int _busy;

    /// <summary>"", or what went wrong: network, file, busy.</summary>
    public static async Task<string> RunAsync(string url, string sha, Action<int> progress)
    {
        if (!url.StartsWith(From, StringComparison.Ordinal) || !url.EndsWith(".exe", StringComparison.Ordinal) || !Regex.IsMatch(sha, "^[0-9a-f]{64}$")) return "file";
        if (System.Threading.Interlocked.Exchange(ref _busy, 1) == 1) return "busy";
        try
        {
            var dir = Path.Combine(Path.GetTempPath(), "Mahameho-" + Guid.NewGuid().ToString("N")); Directory.CreateDirectory(dir);
            var file = Path.Combine(dir, "controlme-setup.exe");
            using (var http = new HttpClient { Timeout = TimeSpan.FromMinutes(15) })
            using (var r = await http.GetAsync(url, HttpCompletionOption.ResponseHeadersRead))
            {
                if (!r.IsSuccessStatusCode) return "network";
                var size = Math.Max(1, r.Content.Headers.ContentLength ?? 1); long got = 0; var told = -1; var buf = new byte[81920];
                using var from = await r.Content.ReadAsStreamAsync(); using var to = File.Create(file);
                for (int n; (n = await from.ReadAsync(buf)) > 0;) { await to.WriteAsync(buf.AsMemory(0, n)); got += n; var p = (int)Math.Min(100, got * 100 / size); if (p >= told + 5) { told = p; progress(p); } }
            }
            string have; using (var f = File.OpenRead(file)) have = Convert.ToHexString(await SHA256.HashDataAsync(f)).ToLowerInvariant();
            if (have != sha) { File.Delete(file); return "file"; }
            Process.Start(new ProcessStartInfo(file, "/SILENT /SUPPRESSMSGBOXES /NORESTART") { UseShellExecute = true });
            return "";
        }
        catch (Exception e) when (e is HttpRequestException or IOException or TaskCanceledException) { return "network"; }
        finally { _busy = 0; }
    }
}
