using System.Windows;

namespace ControlMe.Agent;

public partial class App : Application
{
    protected override void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);
        // Keep the agent alive when the window is closed; the tray icon
        // (future) owns the lifetime. For the MVP, closing the window exits.
        ShutdownMode = ShutdownMode.OnMainWindowClose;
    }
}
