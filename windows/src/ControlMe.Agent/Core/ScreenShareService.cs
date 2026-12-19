using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;

namespace ControlMe.Agent.Core;

/// <summary>
/// Screen sharing + remote input, gated by explicit on-device consent.
///
/// Flow for every session:
///   1. The device owner turns on the "share my screen" switch in the agent
///      window. That — and only that — creates the consented session on the
///      backend (the remote admin can NEVER create it).
///   2. A banner stays visible for the whole session; the user can end it at
///      any time by turning the switch off.
///   3. Remote mouse/keyboard input is a SEPARATE switch: it stays off unless
///      the user also turns on "allow remote control" for the session.
///
/// Transport is screenshot streaming: while a session is active the agent
/// captures the screen (~1 frame/second), JPEG-encodes it and uploads the
/// latest frame to the backend, which the owner's dashboard polls. This is
/// not smooth video — it is a periodic still that refreshes about once a
/// second. Capture here produces the JPEG; AgentService owns the upload loop.
/// </summary>
public sealed class ScreenShareService
{
    private readonly AgentLogger _log;
    private bool _sessionActive;
    private bool _inputAllowedThisSession;

    /// <summary>Set from the MainWindow switches. Revoking ends any session.</summary>
    public bool ScreenShareConsentEnabled { get; set; }
    public bool RemoteInputConsentEnabled { get; set; }

    public bool IsSessionActive => _sessionActive;
    public bool IsInputAllowed => _sessionActive && _inputAllowedThisSession;

    public ScreenShareService(AgentLogger log) => _log = log;

    /// <summary>
    /// Begin a session. Honest gate: refuses unless the on-device screen-share
    /// switch is on. Called when the owner's START_SCREEN_SHARE arrives, or
    /// right after the device turns the switch on.
    /// </summary>
    public bool Start()
    {
        if (!ScreenShareConsentEnabled)
        {
            _log.Warn("Screen share refused: the share switch is off on this device.");
            return false;
        }
        _sessionActive = true;
        _inputAllowedThisSession = RemoteInputConsentEnabled;
        _log.Info($"Screen-share session started. Remote control: {(_inputAllowedThisSession ? "allowed" : "view-only")}.");
        return true;
    }

    /// <summary>Raise/lower remote-input permission within a live session.</summary>
    public void SetInputAllowed(bool allowed)
    {
        _inputAllowedThisSession = allowed && _sessionActive && RemoteInputConsentEnabled;
    }

    public void Stop()
    {
        if (!_sessionActive) return;
        _sessionActive = false;
        _inputAllowedThisSession = false;
        _log.Info("Screen-share session stopped.");
    }

    // ---------------------------------------------------------------------
    // Capture — GDI BitBlt of the whole virtual desktop, encoded to JPEG
    // through WPF's own imaging (no System.Drawing dependency). Returns a
    // base64 JPEG, or null if capture failed this tick.
    // ---------------------------------------------------------------------
    public string? CaptureJpegBase64(int maxWidth = 1280, int quality = 50)
    {
        if (!_sessionActive) return null;
        IntPtr screenDc = IntPtr.Zero, memDc = IntPtr.Zero, hBitmap = IntPtr.Zero, old = IntPtr.Zero;
        try
        {
            int x = GetSystemMetrics(SM_XVIRTUALSCREEN);
            int y = GetSystemMetrics(SM_YVIRTUALSCREEN);
            int w = GetSystemMetrics(SM_CXVIRTUALSCREEN);
            int h = GetSystemMetrics(SM_CYVIRTUALSCREEN);
            if (w <= 0 || h <= 0) return null;

            screenDc = GetDC(IntPtr.Zero);
            memDc = CreateCompatibleDC(screenDc);
            hBitmap = CreateCompatibleBitmap(screenDc, w, h);
            old = SelectObject(memDc, hBitmap);
            // CAPTUREBLT (0x40000000) also grabs layered windows.
            BitBlt(memDc, 0, 0, w, h, screenDc, x, y, SRCCOPY | CAPTUREBLT);

            var source = System.Windows.Interop.Imaging.CreateBitmapSourceFromHBitmap(
                hBitmap, IntPtr.Zero, Int32Rect.Empty,
                BitmapSizeOptions.FromEmptyOptions());

            BitmapSource toEncode = source;
            if (w > maxWidth)
            {
                double scale = (double)maxWidth / w;
                toEncode = new TransformedBitmap(source, new ScaleTransform(scale, scale));
            }

            var encoder = new JpegBitmapEncoder { QualityLevel = Math.Clamp(quality, 20, 90) };
            encoder.Frames.Add(BitmapFrame.Create(toEncode));
            using var ms = new MemoryStream();
            encoder.Save(ms);
            return Convert.ToBase64String(ms.ToArray());
        }
        catch (Exception ex)
        {
            _log.Error($"Screen capture failed: {ex.Message}");
            return null;
        }
        finally
        {
            if (old != IntPtr.Zero) SelectObject(memDc, old);
            if (hBitmap != IntPtr.Zero) DeleteObject(hBitmap);
            if (memDc != IntPtr.Zero) DeleteDC(memDc);
            if (screenDc != IntPtr.Zero) ReleaseDC(IntPtr.Zero, screenDc);
        }
    }

    // ---------------------------------------------------------------------
    // Remote input. GATED: silently ignored unless a consented session is
    // active AND remote input was allowed for it. Injected with Win32
    // SendInput — the same API assistive tools use.
    // ---------------------------------------------------------------------
    public bool InjectInput(RemoteInputEvent input)
    {
        if (!_sessionActive || !_inputAllowedThisSession)
        {
            _log.Warn("Remote input ignored: no consented session with control is active.");
            return false;
        }
        try
        {
            switch (input.Kind)
            {
                case "click": return Click(input.X, input.Y, input.Button, input.Double);
                case "scroll": return Scroll(input.X, input.Y, input.ScrollDy);
                case "key": return Key(input.KeyCode, input.Ctrl, input.Alt, input.Shift, input.Meta);
                case "text": return TypeText(input.Text);
                default:
                    _log.Warn($"Remote input ignored: unknown kind '{input.Kind}'.");
                    return false;
            }
        }
        catch (Exception ex)
        {
            _log.Error($"Remote input failed: {ex.Message}");
            return false;
        }
    }

    // x,y are 0..1 fractions of the virtual desktop; SendInput absolute
    // coordinates are 0..65535 over the virtual desktop (VIRTUALDESK flag).
    private static ushort Norm(double f) => (ushort)Math.Clamp((int)Math.Round(f * 65535.0), 0, 65535);

    private bool Click(double fx, double fy, int button, bool dbl)
    {
        uint down, up;
        switch (button)
        {
            case 1: down = MOUSEEVENTF_RIGHTDOWN; up = MOUSEEVENTF_RIGHTUP; break;
            case 2: down = MOUSEEVENTF_MIDDLEDOWN; up = MOUSEEVENTF_MIDDLEUP; break;
            default: down = MOUSEEVENTF_LEFTDOWN; up = MOUSEEVENTF_LEFTUP; break;
        }
        ushort nx = Norm(fx), ny = Norm(fy);
        uint moveFlags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
        int clicks = dbl ? 2 : 1;
        var inputs = new INPUT[1 + clicks * 2];
        inputs[0] = Mouse(nx, ny, moveFlags);
        int i = 1;
        for (int c = 0; c < clicks; c++)
        {
            inputs[i++] = Mouse(nx, ny, down | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK);
            inputs[i++] = Mouse(nx, ny, up | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK);
        }
        return Send(inputs);
    }

    private bool Scroll(double fx, double fy, int dy)
    {
        ushort nx = Norm(fx), ny = Norm(fy);
        var inputs = new[]
        {
            Mouse(nx, ny, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK),
            Mouse(nx, ny, MOUSEEVENTF_WHEEL, mouseData: unchecked((uint)(-dy * 120))),
        };
        return Send(inputs);
    }

    private bool Key(int vk, bool ctrl, bool alt, bool shift, bool meta)
    {
        if (vk <= 0) return false;
        var list = new System.Collections.Generic.List<INPUT>();
        if (ctrl) list.Add(KeyInput(VK_CONTROL, false));
        if (alt) list.Add(KeyInput(VK_MENU, false));
        if (shift) list.Add(KeyInput(VK_SHIFT, false));
        if (meta) list.Add(KeyInput(VK_LWIN, false));
        list.Add(KeyInput((ushort)vk, false));
        list.Add(KeyInput((ushort)vk, true));
        if (meta) list.Add(KeyInput(VK_LWIN, true));
        if (shift) list.Add(KeyInput(VK_SHIFT, true));
        if (alt) list.Add(KeyInput(VK_MENU, true));
        if (ctrl) list.Add(KeyInput(VK_CONTROL, true));
        return Send(list.ToArray());
    }

    private bool TypeText(string? text)
    {
        if (string.IsNullOrEmpty(text)) return false;
        var list = new System.Collections.Generic.List<INPUT>(text.Length * 2);
        foreach (char ch in text)
        {
            list.Add(UnicodeInput(ch, false));
            list.Add(UnicodeInput(ch, true));
        }
        return Send(list.ToArray());
    }

    private bool Send(INPUT[] inputs)
    {
        uint sent = SendInput((uint)inputs.Length, inputs, Marshal.SizeOf<INPUT>());
        if (sent != inputs.Length)
            _log.Warn($"SendInput delivered {sent}/{inputs.Length} events (error {Marshal.GetLastWin32Error()}).");
        return sent == inputs.Length;
    }

    private static INPUT Mouse(ushort x, ushort y, uint flags, uint mouseData = 0) => new()
    {
        Type = INPUT_MOUSE,
        U = new InputUnion { Mouse = new MOUSEINPUT { Dx = x, Dy = y, MouseData = mouseData, Flags = flags } },
    };

    private static INPUT KeyInput(ushort vk, bool up) => new()
    {
        Type = INPUT_KEYBOARD,
        U = new InputUnion { Keyboard = new KEYBDINPUT { Vk = vk, Flags = up ? KEYEVENTF_KEYUP : 0 } },
    };

    private static INPUT UnicodeInput(char ch, bool up) => new()
    {
        Type = INPUT_KEYBOARD,
        U = new InputUnion { Keyboard = new KEYBDINPUT { Vk = 0, Scan = ch, Flags = KEYEVENTF_UNICODE | (up ? KEYEVENTF_KEYUP : 0) } },
    };

    // --- Win32 constants ---
    private const int SM_XVIRTUALSCREEN = 76, SM_YVIRTUALSCREEN = 77,
                      SM_CXVIRTUALSCREEN = 78, SM_CYVIRTUALSCREEN = 79;
    private const uint SRCCOPY = 0x00CC0020, CAPTUREBLT = 0x40000000;
    private const uint INPUT_MOUSE = 0, INPUT_KEYBOARD = 1;
    private const uint MOUSEEVENTF_MOVE = 0x0001, MOUSEEVENTF_ABSOLUTE = 0x8000, MOUSEEVENTF_VIRTUALDESK = 0x4000,
                       MOUSEEVENTF_LEFTDOWN = 0x0002, MOUSEEVENTF_LEFTUP = 0x0004,
                       MOUSEEVENTF_RIGHTDOWN = 0x0008, MOUSEEVENTF_RIGHTUP = 0x0010,
                       MOUSEEVENTF_MIDDLEDOWN = 0x0020, MOUSEEVENTF_MIDDLEUP = 0x0040,
                       MOUSEEVENTF_WHEEL = 0x0800;
    private const uint KEYEVENTF_KEYUP = 0x0002, KEYEVENTF_UNICODE = 0x0004;
    private const ushort VK_SHIFT = 0x10, VK_CONTROL = 0x11, VK_MENU = 0x12, VK_LWIN = 0x5B;

    // --- Win32 imports (GDI capture) ---
    [DllImport("user32.dll")] private static extern int GetSystemMetrics(int nIndex);
    [DllImport("user32.dll")] private static extern IntPtr GetDC(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern int ReleaseDC(IntPtr hWnd, IntPtr hDc);
    [DllImport("gdi32.dll")] private static extern IntPtr CreateCompatibleDC(IntPtr hDc);
    [DllImport("gdi32.dll")] private static extern bool DeleteDC(IntPtr hDc);
    [DllImport("gdi32.dll")] private static extern IntPtr CreateCompatibleBitmap(IntPtr hDc, int w, int h);
    [DllImport("gdi32.dll")] private static extern IntPtr SelectObject(IntPtr hDc, IntPtr hObj);
    [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr hObj);
    [DllImport("gdi32.dll")] private static extern bool BitBlt(IntPtr hDest, int xDest, int yDest, int w, int h, IntPtr hSrc, int xSrc, int ySrc, uint rop);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    [StructLayout(LayoutKind.Sequential)]
    private struct INPUT { public uint Type; public InputUnion U; }

    [StructLayout(LayoutKind.Explicit)]
    private struct InputUnion
    {
        [FieldOffset(0)] public MOUSEINPUT Mouse;
        [FieldOffset(0)] public KEYBDINPUT Keyboard;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MOUSEINPUT
    {
        public int Dx; public int Dy; public uint MouseData; public uint Flags;
        public uint Time; public IntPtr ExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct KEYBDINPUT
    {
        public ushort Vk; public ushort Scan; public uint Flags; public uint Time;
        public IntPtr ExtraInfo;
    }
}

/// <summary>One remote input action, decoded from a REMOTE_INPUT command.</summary>
public sealed record RemoteInputEvent(
    string Kind,            // "click" | "scroll" | "key" | "text"
    double X = 0, double Y = 0,   // 0..1 fractions of the shared frame
    int Button = 0,         // 0=left 1=right 2=middle
    bool Double = false,
    int ScrollDy = 0,       // + down / - up
    int KeyCode = 0,        // Windows virtual-key code
    bool Ctrl = false, bool Alt = false, bool Shift = false, bool Meta = false,
    string? Text = null);
