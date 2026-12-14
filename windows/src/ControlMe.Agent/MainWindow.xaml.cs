using System;
using System.Collections.ObjectModel;
using System.Linq;
using System.Windows;
using ControlMe.Agent.Core;
using ControlMe.Agent.Services;

namespace ControlMe.Agent;

/// <summary>
/// Status window for the managed device. Shows link state, installed
/// programs, consent toggles and the agent log. It never claims a command
/// succeeded — statuses come from the agent service after device ack.
/// </summary>
public partial class MainWindow : Window
{
    private readonly AgentService _service;
    private readonly AgentConfig _config;
    private readonly AgentLogger _logger;
    private readonly ObservableCollection<InstalledAppView> _apps = new();

    public MainWindow(AgentService service, AgentConfig config, AgentLogger logger)
    {
        InitializeComponent();
        _service = service;
        _config = config;
        _logger = logger;

        AppsList.ItemsSource = _apps;
        DeviceText.Text = $"Device: {_config.DeviceName}  •  ID: {(_config.DeviceId.Length > 0 ? _config.DeviceId : "not linked")}";
        AccountText.Text = DeviceTokenStore.HasToken
            ? "Linked to your ControlMe account."
            : "Not linked yet — create a device token in the ControlMe Dashboard and paste it below.";
        RefreshTokenText();
        ScreenShareToggle.IsChecked = _config.ScreenShareEnabled;
        _logger.LineLogged += line => Dispatcher.Invoke(() =>
        {
            LogList.Items.Add(line);
            if (LogList.Items.Count > 200) LogList.Items.RemoveAt(0);
            LogList.ScrollIntoView(LogList.Items[^1]);
        });
        _service.StatusChanged += s => Dispatcher.Invoke(() => SetStatus(s));
        Loaded += async (_, _) => await RefreshAppsAsync();
    }

    private void SetStatus(AgentStatus status)
    {
        StatusText.Text = status switch
        {
            AgentStatus.Connected => "● Connected",
            AgentStatus.Offline => "● Offline",
            AgentStatus.Error => "● Error — see log",
            _ => "● Starting…",
        };
        LastSeenText.Text = $"Last sync: {DateTime.Now:HH:mm:ss}";
    }

    private async System.Threading.Tasks.Task RefreshAppsAsync()
    {
        var apps = await System.Threading.Tasks.Task.Run(CommandExecutor.GetInstalledApps);
        _apps.Clear();
        foreach (var a in apps.OrderBy(a => a.DisplayName))
            _apps.Add(new InstalledAppView(a));
        AppsCountText.Text = $"{_apps.Count} programs installed";
    }

    private void RefreshTokenText()
    {
        TokenText.Text = DeviceTokenStore.HasToken
            ? "A device token is saved (encrypted) on this device."
            : "No device token saved yet — the agent stays Offline until one is pasted.";
    }

    private void SaveToken_Click(object sender, RoutedEventArgs e)
    {
        var token = TokenBox.Password.Trim();
        if (!token.StartsWith("cm_live_"))
        {
            _logger.Warn("That does not look like a ControlMe device token (it should start with cm_live_). Nothing was saved.");
            return;
        }
        DeviceTokenStore.Save(token);
        TokenBox.Clear();
        RefreshTokenText();
        AccountText.Text = "Linked to your ControlMe account.";
        _logger.Info("Device token saved. The agent will use it from the next sync cycle.");
    }

    private async void RefreshApps_Click(object sender, RoutedEventArgs e) => await RefreshAppsAsync();
    private async void SyncNow_Click(object sender, RoutedEventArgs e) => await _service.SyncOnceAsync();

    private void ScreenShareToggle_Changed(object sender, RoutedEventArgs e)
    {
        _service.SetScreenShareConsent(ScreenShareToggle.IsChecked == true);
        _logger.Info($"Screen-share consent: {(ScreenShareToggle.IsChecked == true ? "allowed (per-session approval still required)" : "revoked")}");
    }

    private void RemoteInputToggle_Changed(object sender, RoutedEventArgs e)
    {
        _service.SetRemoteInputConsent(RemoteInputToggle.IsChecked == true);
        _logger.Info($"Remote-input consent: {(RemoteInputToggle.IsChecked == true ? "allowed (per-session approval still required)" : "revoked")}");
    }

    private void Unlink_Click(object sender, RoutedEventArgs e)
    {
        if (MessageBox.Show("Unlink this device from ControlMe? Remote management will stop.",
                "Unlink device", MessageBoxButton.YesNo, MessageBoxImage.Warning) != MessageBoxResult.Yes)
            return;
        _service.Unlink();
        AccountText.Text = "Not linked.";
        RefreshTokenText();
        _logger.Info("Device unlinked by user.");
    }

    private sealed record InstalledAppView(InstalledApp App)
    {
        public string DisplayName => App.DisplayName;
        public string Version => App.Version;
        public string Status => App.IsBlocked ? "Blocked" : "Allowed";
    }
}
