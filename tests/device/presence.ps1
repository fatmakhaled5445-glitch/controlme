Add-Type @"
using System; using System.Runtime.InteropServices;
public class P {
 [StructLayout(LayoutKind.Sequential)] public struct L { public uint s; public uint t; }
 [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref L l);
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
 [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, UIntPtr e);
 public static string Look() { var l = new L(); l.s = 8; var ok = GetLastInputInfo(ref l); uint p; var h = GetForegroundWindow(); GetWindowThreadProcessId(h, out p);
  string n = "?"; try { n = System.Diagnostics.Process.GetProcessById((int)p).ProcessName; } catch {} return "ok=" + ok + " idleMs=" + unchecked((uint)Environment.TickCount - l.t) + " tick=" + (uint)Environment.TickCount + " last=" + l.t + " front=" + n + " hwnd=" + h; }
}
"@
"before: " + [P]::Look()
[P]::keybd_event(0x27,0,0,[UIntPtr]::Zero); [P]::keybd_event(0x27,0,2,[UIntPtr]::Zero); Start-Sleep -Milliseconds 300
"after:  " + [P]::Look()
