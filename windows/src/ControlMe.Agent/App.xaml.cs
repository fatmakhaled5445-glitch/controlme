using System.Windows;

namespace ControlMe.Agent;

public partial class App : System.Windows.Application
{
    protected override void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);
        // Closing the window hides it; only «إنهاء» next to the clock exits.
        ShutdownMode = ShutdownMode.OnExplicitShutdown;
    }
}
