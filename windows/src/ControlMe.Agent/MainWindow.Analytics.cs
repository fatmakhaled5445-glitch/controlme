using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using ControlMe.Agent.Core;

namespace ControlMe.Agent;

/// <summary>
/// Account-based analytics for the Usage page: when the owner is signed in,
/// pull every device's usage from the account (same rows the dashboard reads)
/// and show one tab per device plus a combined "all devices" tab, a date
/// range, and the real program icons. When not signed in, the page keeps its
/// local (this-PC-only) view. Nothing here reads anyone else's data — RLS
/// limits every row to the signed-in owner.
/// </summary>
public partial class MainWindow
{
    private string _accUsageScope = "all";          // "all" or a device id
    private string _accUsageRange = "7";            // "1" | "7" | "30"
    private List<AccountClient.DeviceInfo> _accDevices = new();
    private List<AccountClient.UsageRow> _accRows = new();
    private Dictionary<string, string> _accIcons = new();
    private int _accUsageToken;                      // guards stale async loads

    /// <summary>Entry point from the page switcher: choose account vs local.</summary>
    private void RenderUsage()
    {
        bool signedIn = _account.IsSignedIn;
        AccountUsagePanel.Visibility = signedIn ? Visibility.Visible : Visibility.Collapsed;
        LocalUsagePanel.Visibility = signedIn ? Visibility.Collapsed : Visibility.Visible;
        UsageSignInHint.Visibility = signedIn ? Visibility.Collapsed : Visibility.Visible;

        RenderLocalUsage();                          // keep the local view filled
        if (signedIn) _ = LoadAccountUsageAsync();
    }

    private void UsageRange_Checked(object sender, RoutedEventArgs e)
    {
        // May fire during XAML load before the other radios / _account exist.
        if (_account is null || URange1 is null || URange30 is null) return;
        _accUsageRange = URange1.IsChecked == true ? "1" : URange30.IsChecked == true ? "30" : "7";
        if (_account.IsSignedIn && AccountUsagePanel.Visibility == Visibility.Visible)
            _ = LoadAccountUsageAsync();
    }

    private async Task LoadAccountUsageAsync()
    {
        int token = ++_accUsageToken;
        int days = _accUsageRange == "1" ? 1 : _accUsageRange == "30" ? 30 : 7;
        var since = DateTime.Now.Date.AddDays(-(days - 1)).ToString("yyyy-MM-dd");

        List<AccountClient.DeviceInfo> devices;
        List<AccountClient.UsageRow> rows;
        Dictionary<string, string> icons;
        try
        {
            devices = await _account.ListDevicesAsync();
            rows = await _account.UsageSinceAsync(since);
            icons = await _account.AppIconsAsync();
        }
        catch { return; }

        if (token != _accUsageToken) return;         // a newer load superseded this one
        _accDevices = devices;
        _accRows = rows;
        _accIcons = icons;

        // Drop a scope that no longer exists.
        if (_accUsageScope != "all" && !_accDevices.Any(d => d.Id == _accUsageScope))
            _accUsageScope = "all";

        BuildScopeTabs();
        RenderAccountUsage();
    }

    private void BuildScopeTabs()
    {
        UsageScopeBar.Children.Clear();
        AddScopeTab("all", "الكل");
        foreach (var d in _accDevices)
            AddScopeTab(d.Id, string.IsNullOrWhiteSpace(d.Name) ? "جهاز" : d.Name);
    }

    private void AddScopeTab(string id, string label)
    {
        var rb = new RadioButton
        {
            Style = (Style)FindResource("SubTab"),
            GroupName = "uscope",
            Content = label,
            Tag = id,
            IsChecked = id == _accUsageScope,
        };
        rb.Checked += ScopeTab_Checked;             // attached after IsChecked, so build doesn't fire it
        UsageScopeBar.Children.Add(rb);
    }

    private void ScopeTab_Checked(object sender, RoutedEventArgs e)
    {
        if (sender is RadioButton rb && rb.Tag is string id && id != _accUsageScope)
        {
            _accUsageScope = id;
            RenderAccountUsage();                    // data already loaded; just re-filter
        }
    }

    private void RenderAccountUsage()
    {
        int days = _accUsageRange == "1" ? 1 : _accUsageRange == "30" ? 30 : 7;

        // Rows for the selected scope.
        IEnumerable<AccountClient.UsageRow> scoped = _accUsageScope == "all"
            ? _accRows
            : _accRows.Where(r => r.DeviceId == _accUsageScope);

        // Per-app totals.
        var perApp = new Dictionary<string, (string Label, long Seconds)>();
        long total = 0;
        foreach (var r in scoped)
        {
            total += r.Seconds;
            if (perApp.TryGetValue(r.AppKey, out var cur))
                perApp[r.AppKey] = (string.IsNullOrEmpty(cur.Label) ? r.AppLabel : cur.Label, cur.Seconds + r.Seconds);
            else
                perApp[r.AppKey] = (r.AppLabel, r.Seconds);
        }

        var scopeName = _accUsageScope == "all"
            ? "كل الأجهزة"
            : (_accDevices.FirstOrDefault(d => d.Id == _accUsageScope)?.Name ?? "جهاز");
        AccUsageTitle.Text = scopeName;
        AccUsageTotal.Text = FmtDur(total);

        var avg = days > 0 ? total / days : total;
        AccUsageNote.Text = $"متوسط يومي: {FmtDur(avg)} · عدد البرامج: {perApp.Count}";

        bool any = total > 0 && perApp.Count > 0;
        AccUsageEmpty.Visibility = any ? Visibility.Collapsed : Visibility.Visible;

        // Top apps with real icons.
        AccUsageTop.Children.Clear();
        var top = perApp.OrderByDescending(a => a.Value.Seconds).Take(12).ToList();
        long topMax = top.Count > 0 ? Math.Max(1, top.Max(a => a.Value.Seconds)) : 1;
        foreach (var a in top)
        {
            _accIcons.TryGetValue(a.Key, out var icon);
            AccUsageTop.Children.Add(AccountAppRow(a.Value.Label, a.Key, a.Value.Seconds, topMax, icon));
        }

        // Per-device breakdown only makes sense on the combined tab.
        AccUsagePerDeviceCard.Visibility =
            (_accUsageScope == "all" && _accDevices.Count > 1) ? Visibility.Visible : Visibility.Collapsed;
        if (_accUsagePerDeviceVisible)
        {
            AccUsagePerDevice.Children.Clear();
            var perDev = _accDevices
                .Select(d => (d, Seconds: _accRows.Where(r => r.DeviceId == d.Id).Sum(r => r.Seconds)))
                .OrderByDescending(x => x.Seconds)
                .ToList();
            long devMax = perDev.Count > 0 ? Math.Max(1, perDev.Max(x => x.Seconds)) : 1;
            foreach (var (d, secs) in perDev)
                AccUsagePerDevice.Children.Add(
                    AppBarRow(string.IsNullOrWhiteSpace(d.Name) ? "جهاز" : d.Name, secs, devMax, "GradBlueLime"));
        }
    }

    private bool _accUsagePerDeviceVisible =>
        _accUsageScope == "all" && _accDevices.Count > 1;

    /// <summary>An app row with the real icon (or a coloured letter fallback),
    /// its name, its time, and a proportional bar.</summary>
    private StackPanel AccountAppRow(string label, string key, long seconds, long max, string? iconB64)
    {
        var holder = new StackPanel { Margin = new Thickness(0, 6, 0, 6) };

        var head = new DockPanel();
        var dur = new TextBlock
        {
            Text = FmtDur(seconds), Foreground = Brush("MutedBrush"),
            FontWeight = FontWeights.SemiBold, FontSize = 12.5,
            VerticalAlignment = VerticalAlignment.Center,
        };
        DockPanel.SetDock(dur, Dock.Left);
        head.Children.Add(dur);

        var left = new StackPanel { Orientation = Orientation.Horizontal };
        var src = iconB64 is null ? null : IconSource(iconB64);
        if (src is not null)
        {
            left.Children.Add(new Border
            {
                Width = 22, Height = 22, CornerRadius = new CornerRadius(6),
                Margin = new Thickness(0, 0, 8, 0), ClipToBounds = true,
                Background = Brush("SurfaceMutedBrush"),
                Child = new System.Windows.Controls.Image { Source = src, Width = 22, Height = 22, Stretch = Stretch.UniformToFill },
            });
        }
        left.Children.Add(new TextBlock
        {
            Text = string.IsNullOrEmpty(label) ? key : label,
            TextTrimming = TextTrimming.CharacterEllipsis, Foreground = Brush("TextBrush"),
            VerticalAlignment = VerticalAlignment.Center,
        });
        head.Children.Add(left);
        holder.Children.Add(head);

        var grid = new Grid { Margin = new Thickness(0, 6, 0, 0) };
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(Math.Max(1, seconds), GridUnitType.Star) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(Math.Max(0, max - seconds), GridUnitType.Star) });
        var fill = new Border { Height = 9, CornerRadius = new CornerRadius(5), Background = BrushOf("GradPurpleBlue") };
        Grid.SetColumn(fill, 0);
        grid.Children.Add(fill);
        holder.Children.Add(grid);
        return holder;
    }

    private static ImageSource? IconSource(string b64)
    {
        try
        {
            var bytes = Convert.FromBase64String(b64);
            var bi = new BitmapImage();
            using var ms = new MemoryStream(bytes);
            bi.BeginInit();
            bi.CacheOption = BitmapCacheOption.OnLoad;
            bi.StreamSource = ms;
            bi.EndInit();
            bi.Freeze();
            return bi;
        }
        catch { return null; }
    }
}
