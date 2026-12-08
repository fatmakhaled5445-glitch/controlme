using System;
using System.IO;
using System.Text.Json;
using System.Windows;
using ControlMe.Agent.Core;
using ControlMe.Agent.Services;

namespace ControlMe.Agent;

/// <summary>
/// Entry point. Loads config, starts the agent background service, then
/// shows the status window. The agent keeps running (tray-able in future)
/// even if the window is closed — closing the window minimises to tray.
/// </summary>
public static class Program
{
    [STAThread]
    public static void Main()
    {
        var app = new App();
        app.InitializeComponent();

        var config = AgentConfig.Load();
        var logger = new AgentLogger();
        var supabase = new SupabaseClient(config, logger);
        var blocker = new AppBlocker(logger);
        var screenShare = new ScreenShareService(logger);
        var executor = new CommandExecutor(blocker, screenShare, logger);
        var service = new AgentService(supabase, executor, blocker, logger, config);

        app.MainWindow = new MainWindow(service, config, logger);
        _ = service.StartAsync(); // fire-and-forget; errors are logged, never crash the UI
        app.Run();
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
    public bool ScreenShareEnabled { get; set; } = false;  // requires on-device consent per session

    public static AgentConfig Load()
    {
        var path = Path.Combine(AppContext.BaseDirectory, "appsettings.json");
        if (File.Exists(path))
        {
            var json = JsonSerializer.Deserialize<AgentConfig>(
                File.ReadAllText(path),
                new JsonSerializerOptions { PropertyNameCaseInsensitive = true });
            if (json is not null) return json;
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
