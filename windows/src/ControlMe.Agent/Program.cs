using System;
using System.IO;
using System.Text.Json;
using System.Linq;
using System.Windows;
using ControlMe.Agent.Core;
using ControlMe.Agent.Services;

namespace ControlMe.Agent;

/// <summary>
/// Entry point. Loads config, starts the agent background service, then
/// shows the status window. The agent keeps running
/// even if the window is closed — closing the window hides it next to the clock.
/// </summary>
public static class Program
{
    [STAThread]
    public static void Main(string[] args)
    {
        // One copy only: two would both count the same minutes. Opening the
        // app again just shows the window of the one that is running.
        using var only = new System.Threading.Mutex(true, "Local\\Mahameho.Agent", out var first);
        using var show = new System.Threading.EventWaitHandle(false, System.Threading.EventResetMode.AutoReset, "Local\\Mahameho.Show");
        if (!first) { show.Set(); return; }

        // Without this, any error while the app is starting (a bad
        // appsettings.json, a XAML/resource problem, a service
        // constructor throwing) kills the process silently: the window
        // never shows and the user sees "nothing happens". Catch it,
        // write a crash log next to the app, and SHOW the reason so the
        // problem is fixable instead of invisible.
        AppDomain.CurrentDomain.UnhandledException += (_, e) => ReportFatal(e.ExceptionObject as Exception);
        System.Threading.Tasks.TaskScheduler.UnobservedTaskException += (_, e) => { e.SetObserved(); };

        try
        {
            var app = new App();
            // After the window exists, a UI-thread error should pop a
            // message, not close the whole app.
            app.DispatcherUnhandledException += (_, e) =>
            {
                ReportFatal(e.Exception, fatal: false);
                e.Handled = true;
            };

            Wall.Start(LocalState.Get("clock_good"), v => LocalState.Set("clock_good", v));
            var config = AgentConfig.Load();
            var logger = new AgentLogger();
            var supabase = new SupabaseClient(config, logger);
            var blocker = new AppBlocker(logger);
            var usage = new UsageTracker(logger);
            blocker.BlockedAttempt += usage.RecordBlocked; // count blocked opens like the phone
            var executor = new CommandExecutor(blocker, logger);
            var alarms = new AlarmClock(LocalState.Get, LocalState.Set, Wall.Now);
            var service = new AgentService(supabase, executor, blocker, logger, config, usage, alarms);

            var window = new MainWindow(service, supabase, blocker, alarms, config, logger);
            app.MainWindow = window;
            // Started by Windows: stay next to the clock, do not pop up.
            if (args.Contains("--background")) window.StartHidden(); else window.Show();
            _ = System.Threading.Tasks.Task.Run(() => { while (true) { show.WaitOne(); window.Dispatcher.BeginInvoke(window.BringUp); } });
            _ = service.StartAsync(); // fire-and-forget; errors are logged, never crash the UI
            app.Run();
        }
        catch (Exception ex)
        {
            ReportFatal(ex);
        }
    }

    /// <summary>Log a startup/fatal error to a file and show it, so a
    /// silent exit becomes a readable message the user can act on.</summary>
    private static void ReportFatal(Exception? ex, bool fatal = true)
    {
        var ver = System.Reflection.Assembly.GetExecutingAssembly().GetName().Version?.ToString() ?? "?";
        var text = ex?.ToString() ?? "خطأ غير معروف.";
        try
        {
            var dir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "ControlMe");
            Directory.CreateDirectory(dir);
            File.AppendAllText(Path.Combine(dir, "crash.log"),
                $"{DateTime.Now:yyyy-MM-dd HH:mm:ss}  [v{ver}]  {text}{Environment.NewLine}{Environment.NewLine}");
        }
        catch { /* logging must never throw */ }

        try
        {
            MessageBox.Show(
                "التطبيق واجه مشكلة وهو بيفتح (النسخة " + ver + "):\n\n" + (ex?.Message ?? text) +
                "\n\nالتفاصيل اتسجّلت في:\n%LocalAppData%\\ControlMe\\crash.log",
                "محاميحو للإنتاجية", MessageBoxButton.OK, MessageBoxImage.Error);
        }
        catch { /* no UI available: the log file is the fallback */ }

        if (fatal) Environment.Exit(1);
    }
}

/// <summary>
/// Runtime configuration. NEVER hardcode secrets: values come from
/// appsettings.json (gitignored) or environment variables. Copy
/// appsettings.example.json to appsettings.json and fill it in.
/// </summary>
public sealed class AgentConfig
{
    public string SupabaseUrl { get; set; } = string.Empty;
    public string SupabaseAnonKey { get; set; } = string.Empty;
    public string DeviceId { get; set; } = string.Empty;   // assigned at link time
    public string DeviceName { get; set; } = Environment.MachineName;
    public int PollIntervalSeconds { get; set; } = 5;

    /// <summary>Why this config cannot link the agent, in plain words
    /// for the log. Empty = linked. Placeholder values from
    /// appsettings.example.json count as missing: they are non-empty
    /// strings, so a length check alone treated an unedited example
    /// file as configured and the agent showed a network-looking
    /// "Error" instead of naming the field that was never filled in.</summary>
    public List<string> ConfigProblems()
    {
        var problems = new List<string>();
        if (string.IsNullOrWhiteSpace(SupabaseUrl) || SupabaseUrl.Contains("YOUR-PROJECT"))
            problems.Add("SupabaseUrl is missing or still the example placeholder");
        else if (!Uri.TryCreate(SupabaseUrl, UriKind.Absolute, out var uri) || (uri.Scheme != "https" && !uri.IsLoopback))
            problems.Add("SupabaseUrl is not a valid https URL");
        if (string.IsNullOrWhiteSpace(SupabaseAnonKey) || SupabaseAnonKey == "YOUR-ANON-KEY")
            problems.Add("SupabaseAnonKey is missing or still the example placeholder");
        // DeviceId is no longer required in the file: the device token
        // (pasted in the status window, DPAPI-encrypted) identifies
        // this device to command-engine. DeviceId stays as an optional
        // display label only.
        return problems;
    }

    public static AgentConfig Load()
    {
        var path = Path.Combine(AppContext.BaseDirectory, "appsettings.json");
        if (File.Exists(path))
        {
            // A malformed appsettings.json must not crash startup: fall
            // through to env vars / defaults and let ConfigProblems()
            // report it in the window instead.
            AgentConfig? json = null;
            try
            {
                json = JsonSerializer.Deserialize<AgentConfig>(
                    File.ReadAllText(path),
                    new JsonSerializerOptions { PropertyNameCaseInsensitive = true });
            }
            catch { json = null; }
            if (json is not null)
            {
                // An empty DeviceName in the file would override the
                // machine-name default with a blank label.
                if (string.IsNullOrWhiteSpace(json.DeviceName))
                    json.DeviceName = Environment.MachineName;
                return json;
            }
        }

        // Fall back to environment variables (CI / service installs).
        return new AgentConfig
        {
            SupabaseUrl = Environment.GetEnvironmentVariable("CONTROLME_SUPABASE_URL") ?? string.Empty,
            SupabaseAnonKey = Environment.GetEnvironmentVariable("CONTROLME_SUPABASE_ANON_KEY") ?? string.Empty,
            DeviceId = Environment.GetEnvironmentVariable("CONTROLME_DEVICE_ID") ?? string.Empty,
        };
    }
}
