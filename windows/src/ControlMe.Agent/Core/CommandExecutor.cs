using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Threading.Tasks;
using Microsoft.Win32;

namespace ControlMe.Agent.Core;

/// <summary>
/// Executes one command and returns a result. The caller (AgentService)
/// owns the status transitions: Delivered → Executing → Success/Failed.
/// Nothing here claims success without actually doing the work.
/// </summary>
public sealed class CommandExecutor
{
    private readonly AppBlocker _blocker;
    private readonly ScreenShareService _screenShare;
    private readonly AgentLogger _log;

    public CommandExecutor(AppBlocker blocker, ScreenShareService screenShare, AgentLogger log)
    {
        _blocker = blocker;
        _screenShare = screenShare;
        _log = log;
    }

    /// <summary>Consent toggles from the UI; revoking ends any active session.</summary>
    public bool ScreenShareConsentEnabled
    {
        get => _screenShare.ScreenShareConsentEnabled;
        set => _screenShare.ScreenShareConsentEnabled = value;
    }
    public bool RemoteInputConsentEnabled
    {
        get => _screenShare.RemoteInputConsentEnabled;
        set => _screenShare.RemoteInputConsentEnabled = value;
    }

    /// <summary>True while a screen-share session is actually running, for
    /// the status window's "الشاشة بتتشارك دلوقتي" banner.</summary>
    public bool IsScreenSharing => _screenShare.IsSessionActive;
    public void StopScreenShareIfActive()
    {
        if (_screenShare.IsSessionActive) _screenShare.Stop();
    }

    /// <summary>Begin a local screen-share session if consent is on.</summary>
    public bool StartScreenShareLocal() => _screenShare.Start();

    /// <summary>Raise/lower remote-control permission within a live session.</summary>
    public void SetInputAllowed(bool allowed) => _screenShare.SetInputAllowed(allowed);

    /// <summary>Capture one JPEG frame (base64) if a session is active.</summary>
    public string? CaptureScreenFrame() => _screenShare.CaptureJpegBase64();

    public async Task<CommandResult> ExecuteAsync(Command cmd)
    {
        _log.Info($"Executing {cmd.Type} ({cmd.Id})");
        await Task.CompletedTask; // all executors are synchronous today
        try
        {
            return cmd.Type switch
            {
                CommandType.LockApp => LockApp(cmd),
                CommandType.BlockApp => BlockApp(cmd),
                CommandType.UnlockApp => UnlockApp(cmd),
                CommandType.AllowApp => AllowApp(cmd),
                CommandType.TempLock => TempLockApp(cmd),
                CommandType.GetInstalledApps => GetInstalledAppsResult(),
                CommandType.GetUsage => GetUsageResult(),
                CommandType.Ping => CommandResult.Success("pong"),
                CommandType.StartScreenShare => StartScreenShare(),
                CommandType.StopScreenShare => StopScreenShare(),
                CommandType.RemoteInput => RemoteInput(cmd),
                CommandType.LockDevice => LockDevice(),
                // Protocol: remote unlock of a secured device is not
                // possible without the user's credentials — fail honestly.
                CommandType.UnlockDevice => CommandResult.Fail(
                    "NOT_SUPPORTED: unlocking a secured Windows session remotely is not possible; the user must sign in on the device."),
                // PRESS_HOME / PRESS_BACK are Android Accessibility
                // navigation; Windows has no equivalent global action.
                CommandType.PressHome or CommandType.PressBack => CommandResult.Fail(
                    "NOT_SUPPORTED: PRESS_HOME/PRESS_BACK are Android-only commands."),
                _ => CommandResult.Fail($"Unknown command type: {cmd.TypeRaw}"),
            };
        }
        catch (Exception ex)
        {
            _log.Error($"{cmd.Type} failed: {ex.Message}");
            return CommandResult.Fail(ex.Message);
        }
    }

    private CommandResult LockApp(Command cmd)
    {
        var exe = ExeOf(cmd);
        if (exe is null) return CommandResult.Fail("Missing payload app identifier (executable/app_id/package_name)");
        // Device-local command lock, persisted apart from backend rules
        // so a rule sync cannot silently cancel it (see AppBlocker).
        _blocker.LockCommand(exe);
        KillRunning(exe);
        return CommandResult.Success($"Locked {exe} until unlocked; running instances terminated.",
            new Dictionary<string, object> { ["locked"] = true });
    }

    private CommandResult BlockApp(Command cmd)
    {
        var exe = ExeOf(cmd);
        if (exe is null) return CommandResult.Fail("Missing payload app identifier (executable/app_id/package_name)");
        // command-engine writes the persistent app_rules row when the
        // command is issued; this local rule enforces immediately and
        // the next sync re-reads the same block from the backend.
        _blocker.Block(exe);
        KillRunning(exe);
        var data = new Dictionary<string, object> { ["locked"] = true };
        if (cmd.PayloadString("rule_id") is { } ruleId) data["rule_id"] = ruleId;
        return CommandResult.Success($"Blocked {exe}; running instances terminated.", data);
    }

    private CommandResult UnlockApp(Command cmd)
    {
        var exe = ExeOf(cmd);
        if (exe is null) return CommandResult.Fail("Missing payload app identifier (executable/app_id/package_name)");
        _blocker.UnlockCommand(exe);
        var stillBlocked = _blocker.IsBlocked(exe);
        return CommandResult.Success(
            stillBlocked
                ? $"Command lock removed for {exe}, but a backend block rule still applies."
                : $"Unlocked {exe}.",
            new Dictionary<string, object> { ["locked"] = stillBlocked });
    }

    private CommandResult TempLockApp(Command cmd)
    {
        var exe = ExeOf(cmd);
        if (exe is null) return CommandResult.Fail("Missing payload app identifier (executable/app_id/package_name)");
        var seconds = cmd.PayloadLong("duration_seconds");
        if (seconds is null or <= 0 or > 30 * 24 * 3600)
            return CommandResult.Fail("TEMP_LOCK requires duration_seconds between 1 and 2592000 (30 days).");
        var until = _blocker.TempLock(exe, TimeSpan.FromSeconds(seconds.Value));
        KillRunning(exe);
        if (until is null)
            return CommandResult.Success(
                $"{exe} is already permanently blocked; TEMP_LOCK left that rule unchanged.",
                new Dictionary<string, object> { ["locked"] = true, ["permanent"] = true });
        return CommandResult.Success(
            $"Temporarily locked {exe} until {until.Value:u}; running instances terminated.",
            new Dictionary<string, object>
            {
                ["locked"] = true,
                ["locked_until"] = until.Value.ToString("o"),
            });
    }

    private CommandResult AllowApp(Command cmd)
    {
        var exe = ExeOf(cmd);
        if (exe is null) return CommandResult.Fail("Missing payload app identifier (executable/app_id/package_name)");
        // command-engine deletes the backend block row at issue time;
        // Allow also clears any LOCK_APP command lock locally.
        _blocker.Allow(exe);
        var stillBlocked = _blocker.IsBlocked(exe);
        var data = new Dictionary<string, object> { ["locked"] = stillBlocked };
        if (cmd.PayloadString("rule_id") is { } ruleId) data["rule_id"] = ruleId;
        return CommandResult.Success(
            stillBlocked
                ? $"Allowed {exe}, but another active rule still blocks it."
                : $"Allowed {exe}.",
            data);
    }

    private static string? ExeOf(Command cmd)
        => cmd.PayloadString("executable", "app_id", "package_name");

    private static void KillRunning(string exe)
    {
        var name = exe.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)
            ? exe[..^4] : exe;
        foreach (var p in Process.GetProcessesByName(name))
        {
            try { p.Kill(entireProcessTree: true); } catch { /* already gone / access denied */ }
        }
    }

    private CommandResult GetInstalledAppsResult()
    {
        var apps = GetInstalledApps();
        // The dashboard locks by executable name, so each entry carries
        // it (derived from the exe path / DisplayIcon) plus the real
        // blocked state — display names alone cannot lock anything.
        var entries = apps.Select(a =>
        {
            var exe = ExecutableName(a);
            return new Dictionary<string, object>
            {
                ["label"] = a.DisplayName,
                ["executable"] = exe,
                ["is_blocked"] = exe.Length > 0 && _blocker.IsBlocked(exe),
            };
        }).ToList();
        return CommandResult.Success($"{apps.Count} installed programs reported.",
            new Dictionary<string, object> { ["apps"] = entries });
    }

    private static string ExecutableName(InstalledApp a)
    {
        if (!string.IsNullOrEmpty(a.ExecutablePath))
            return System.IO.Path.GetFileName(a.ExecutablePath);
        return string.Empty;
    }

    private CommandResult GetUsageResult()
    {
        var entries = Process.GetProcesses()
            .Where(p => { try { return p.MainWindowHandle != IntPtr.Zero; } catch { return false; } })
            .Select(p => new AppUsageEntry
            {
                ProcessName = p.ProcessName,
                WorkingSetBytes = SafeWorkingSet(p),
            }).ToList();
        return CommandResult.Success($"{entries.Count} foreground processes sampled.",
            new Dictionary<string, object>
            {
                ["processes"] = entries.Select(e => new { e.ProcessName, e.WorkingSetBytes }).ToList(),
            });
    }

    private static long SafeWorkingSet(Process p)
    {
        try { return p.WorkingSet64; } catch { return 0; }
    }

    private CommandResult StartScreenShare()
    {
        // Consent lives on the device: the owner can only ask to view once
        // the device owner has turned the "share my screen" switch on. If it
        // is off, we fail honestly and tell them what to do.
        if (_screenShare.Start())
            return CommandResult.Success("Screen-share session is active.");
        return CommandResult.Fail(
            "NOT_CONSENTED: screen sharing is off on this device. The device owner must turn on the share switch in the agent window.");
    }

    private CommandResult StopScreenShare()
    {
        _screenShare.Stop();
        return CommandResult.Success("Screen-share session stopped.");
    }

    private CommandResult RemoteInput(Command cmd)
    {
        var kind = cmd.PayloadString("kind");
        if (kind is null) return CommandResult.Fail("REMOTE_INPUT requires a 'kind'.");
        var ev = new RemoteInputEvent(
            Kind: kind,
            X: cmd.PayloadDouble("x") ?? 0,
            Y: cmd.PayloadDouble("y") ?? 0,
            Button: (int)(cmd.PayloadLong("button") ?? 0),
            Double: cmd.PayloadBool("double"),
            ScrollDy: (int)(cmd.PayloadLong("dy") ?? 0),
            KeyCode: (int)(cmd.PayloadLong("code") ?? 0),
            Ctrl: cmd.PayloadBool("ctrl"),
            Alt: cmd.PayloadBool("alt"),
            Shift: cmd.PayloadBool("shift"),
            Meta: cmd.PayloadBool("meta"),
            Text: cmd.PayloadString("text"));
        // Injection is gated inside ScreenShareService: it refuses unless a
        // consented session with remote control is active. The command-engine
        // already refused to queue this without such a session, but the
        // device stays the final gate.
        if (_screenShare.InjectInput(ev))
            return CommandResult.Success($"Remote input ({kind}) applied.");
        return CommandResult.Fail(
            "NOT_CONSENTED: remote control is not enabled on this device, or the input could not be delivered.");
    }

    private static CommandResult LockDevice()
    {
        // Locks the Windows session (Win+L equivalent). The user unlocks with
        // their own credentials; the agent never knows or sets a password.
        if (!NativeMethods.LockWorkStation())
            return CommandResult.Fail("LockWorkStation failed.");
        return CommandResult.Success("Workstation locked.");
    }

    /// <summary>
    /// Installed programs from the registry Uninstall keys (both 64-bit and
    /// 32-bit views), plus currently running processes for apps that have no
    /// uninstall entry (e.g. portable / Store apps). No admin rights needed
    /// to read.
    /// </summary>
    public static List<InstalledApp> GetInstalledApps()
    {
        var apps = new Dictionary<string, InstalledApp>(StringComparer.OrdinalIgnoreCase);
        foreach (var view in new[] { RegistryView.Registry64, RegistryView.Registry32 })
        {
            using var baseKey = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, view);
            using var key = baseKey.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall");
            if (key is null) continue;
            foreach (var sub in key.GetSubKeyNames())
            {
                using var sk = key.OpenSubKey(sub);
                var name = sk?.GetValue("DisplayName") as string;
                if (string.IsNullOrWhiteSpace(name)) continue;
                if (sk?.GetValue("SystemComponent") is int sc && sc == 1) continue;
                apps[name] = new InstalledApp
                {
                    DisplayName = name,
                    Version = sk?.GetValue("DisplayVersion") as string ?? string.Empty,
                    UninstallKey = sub,
                    ExecutablePath = ExeFromDisplayIcon(sk?.GetValue("DisplayIcon") as string),
                };
            }
        }
        // Also surface running GUI processes so portable apps are visible.
        foreach (var p in Process.GetProcesses())
        {
            try
            {
                if (p.MainWindowHandle == IntPtr.Zero) continue;
                var name = p.MainWindowTitle;
                if (name.Length == 0) continue;
                var key = p.ProcessName;
                if (!apps.ContainsKey(key))
                    apps[key] = new InstalledApp { DisplayName = key, ExecutablePath = SafePath(p) };
            }
            catch { /* process exited mid-enumeration */ }
        }
        return apps.Values.OrderBy(a => a.DisplayName).ToList();
    }

    private static string? SafePath(Process p)
    {
        try { return p.MainModule?.FileName; } catch { return null; }
    }

    /// DisplayIcon is usually "C:\...\app.exe,0" — keep the exe path so
    /// the dashboard can lock by executable name.
    private static string? ExeFromDisplayIcon(string? icon)
    {
        if (string.IsNullOrWhiteSpace(icon)) return null;
        var path = icon.Split(',')[0].Trim().Trim('"');
        return path.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ? path : null;
    }
}

internal static class NativeMethods
{
    [System.Runtime.InteropServices.DllImport("user32.dll", SetLastError = true)]
    public static extern bool LockWorkStation();

    // Foreground-window sampling for usage tracking (reads the process
    // behind the active window and the window's title bar text — e.g.
    // "Facebook - Google Chrome" — so usage can show what you were doing,
    // never the page/document content itself).
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [System.Runtime.InteropServices.DllImport("user32.dll", SetLastError = true)]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    [System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode, SetLastError = true)]
    public static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder text, int count);

    [System.Runtime.InteropServices.DllImport("user32.dll", SetLastError = true)]
    public static extern int GetWindowTextLength(IntPtr hWnd);
}
