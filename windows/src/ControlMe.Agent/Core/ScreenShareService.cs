using System;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows;

namespace ControlMe.Agent.Core;

/// <summary>
/// Screen sharing + remote input, gated by explicit on-device consent.
///
/// Flow for every session:
///   1. Controller sends START_SCREEN_SHARE.
///   2. This device shows a consent dialog — the remote admin CANNOT bypass
///      it. The session starts only if the local user clicks Allow.
///   3. A banner stays visible for the whole session; the user can end it
///      at any time from the agent window (Stop button / toggles).
///   4. Remote mouse/keyboard input is a SEPARATE consent: it stays off
///      unless the user also allowed remote input for this session.
///
/// MVP transport: this class implements the consent state machine and the
/// screen-capture hook points. Actual frame transport is a placeholder:
/// WebRTC (e.g. via a signalling channel on Supabase Realtime) is the
/// planned transport — see TODOs. No frames leave the device in this MVP.
/// </summary>
public sealed class ScreenShareService
{
    private readonly AgentLogger _log;
    private bool _sessionActive;
    private bool _inputAllowedThisSession;

    /// <summary>Set from the MainWindow toggles. Revoking ends any session.</summary>
    public bool ScreenShareConsentEnabled { get; set; }
    public bool RemoteInputConsentEnabled { get; set; }

    public bool IsSessionActive => _sessionActive;

    public ScreenShareService(AgentLogger log) => _log = log;

    /// <summary>
    /// Called when a START_SCREEN_SHARE command arrives. Shows a modal
    /// consent dialog on the device owner's screen. Returns true only if
    /// the owner clicked Allow.
    /// </summary>
    public Task<bool> RequestStartAsync(Command cmd)
    {
        if (!ScreenShareConsentEnabled)
        {
            _log.Warn("Screen share refused: consent toggle is off on this device.");
            return Task.FromResult(false);
        }

        // Must run on the UI thread — the caller (AgentService) marshals this.
        var result = Application.Current.Dispatcher.Invoke(() =>
            MessageBox.Show(
                "A ControlMe administrator wants to view this screen.\n\n" +
                "Allow screen sharing for this session? You can stop it at any time.",
                "ControlMe — screen-share request",
                MessageBoxButton.YesNo, MessageBoxImage.Question));

        if (result != MessageBoxResult.Yes)
        {
            _log.Warn("Screen share refused: device owner declined the request.");
            return Task.FromResult(false);
        }

        _sessionActive = true;
        _inputAllowedThisSession = RemoteInputConsentEnabled;
        _log.Info($"Screen-share session started. Remote input: {(_inputAllowedThisSession ? "allowed" : "view-only")}.");
        // TODO (MVP transport): start frame capture + WebRTC peer connection here.
        //   Capture: Graphics.CopyFromScreen / Windows.Graphics.Capture (WinRT).
        //   Transport: WebRTC data/video channel, signalled via Supabase Realtime
        //   on the `screen_share:{device_id}` channel. No frames are sent yet.
        return Task.FromResult(true);
    }

    public void Stop()
    {
        if (!_sessionActive) return;
        _sessionActive = false;
        _inputAllowedThisSession = false;
        _log.Info("Screen-share session stopped.");
        // TODO: close the WebRTC peer connection and stop capture.
    }

    /// <summary>
    /// Remote mouse/keyboard input. GATED: throws unless a consented session
    /// is active AND remote input was allowed for this session. Input is
    /// injected with Win32 SendInput — the same API assistive tools use.
    /// </summary>
    public void InjectInput(RemoteInputEvent input)
    {
        if (!_sessionActive || !_inputAllowedThisSession)
            throw new InvalidOperationException(
                "Remote input is not allowed: no consented session with input permission is active.");

        // TODO (MVP): translate RemoteInputEvent (mouse move/click, key down/up)
        // into INPUT structs and call SendInput. Kept unimplemented until the
        // WebRTC data channel exists — the gate above is the security contract.
        throw new NotImplementedException(
            "Remote input transport (WebRTC data channel) is not yet wired up. " +
            "Consent gating is implemented; injection is intentionally absent.");
    }
}

public sealed record RemoteInputEvent(
    string Kind,      // "mouse_move" | "mouse_click" | "key_down" | "key_up"
    int X = 0, int Y = 0,
    int Button = 0,   // 0=left, 1=right, 2=middle
    int KeyCode = 0); // Windows virtual-key code

internal static partial class NativeInput
{
    [LibraryImport("user32.dll", SetLastError = true)]
    public static partial uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    [StructLayout(LayoutKind.Sequential)]
    public struct INPUT
    {
        public uint Type; // 0 = mouse, 1 = keyboard
        public InputUnion U;
    }

    [StructLayout(LayoutKind.Explicit)]
    public struct InputUnion
    {
        [FieldOffset(0)] public MOUSEINPUT Mouse;
        [FieldOffset(0)] public KEYBDINPUT Keyboard;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct MOUSEINPUT
    {
        public int Dx; public int Dy; public uint MouseData; public uint Flags;
        public uint Time; public IntPtr ExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct KEYBDINPUT
    {
        public ushort Vk; public ushort Scan; public uint Flags; public uint Time;
        public IntPtr ExtraInfo;
    }
}
