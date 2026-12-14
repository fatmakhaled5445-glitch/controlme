using System.Windows;

namespace ControlMe.Agent;

public partial class App : System.Windows.Application
{
    protected override void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);
        // The tray icon owns the lifetime: closing the window minimises
        // to tray (MainWindow.OnClosing); only the tray's "إنهاء" exits.
        ShutdownMode = ShutdownMode.OnExplicitShutdown;
    }
}
