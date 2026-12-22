param([string]$app = "charmap")
Add-Type @"
using System; using System.Runtime.InteropServices;
public class P {
 [StructLayout(LayoutKind.Sequential)] public struct L { public uint s; public uint t; }
 [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref L l);
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
 [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, UIntPtr e);
 [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
 public static string Look() { var l = new L(); l.s = 8; var ok = GetLastInputInfo(ref l); uint p; var h = GetForegroundWindow(); GetWindowThreadProcessId(h, out p);
  string n = "?"; try { n = System.Diagnostics.Process.GetProcessById((int)p).ProcessName; } catch {} return "ok=" + ok + " idleMs=" + unchecked((uint)Environment.TickCount - l.t) + " tick=" + (uint)Environment.TickCount + " last=" + l.t + " front=" + n + " hwnd=" + h; }
}
"@
# Move this app out of the way and bring the other program to the front.
foreach ($a in Get-Process ControlMe.Agent, charmap -ErrorAction SilentlyContinue) { if ($a.ProcessName -ne $app) { [void][P]::ShowWindow($a.MainWindowHandle, 6) } }
[void][P]::SetForegroundWindow((Get-Process $app | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1).MainWindowHandle); Start-Sleep -Milliseconds 200
"before: " + [P]::Look()
[P]::keybd_event(0x27,0,0,[UIntPtr]::Zero); [P]::keybd_event(0x27,0,2,[UIntPtr]::Zero); Start-Sleep -Milliseconds 300
"after:  " + [P]::Look()
