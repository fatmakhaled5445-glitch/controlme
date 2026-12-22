using System;
using System.Collections.Generic;
using System.Text.Json;
using System.Windows;
using ControlMe.Agent.Core;

namespace ControlMe.Agent;

/// <summary>
/// The «اللياقة والتغذية» tab. It shows the very same fitness &amp; nutrition
/// module as the web dashboard, but embedded inside the app and opened
/// already signed-in with the owner account — no second login.
///
/// The owner session (if she signed in on the الإنتاجية/account screen) is
/// handed to the page as <c>window.CMNative.get()</c>, injected before the
/// page's own scripts run, so the tokens never travel in the URL. When she is
/// not signed in we show a short hint pointing her to the account sign-in
/// instead of dumping her on the web login.
/// </summary>
public partial class MainWindow
{
    private const string FitnessUrl = "https://controlme-dashboard.vercel.app/";
    private bool _fitnessReady;

    private async void RenderFitness()
    {
        var signedIn = _account.IsSignedIn;
        FitnessSignInHint.Visibility = signedIn ? Visibility.Collapsed : Visibility.Visible;
        FitnessWeb.Visibility = signedIn ? Visibility.Visible : Visibility.Collapsed;
        if (!signedIn) return;
        if (_fitnessReady) return; // already loaded; keep her place between tab switches

        try
        {
            await FitnessWeb.EnsureCoreWebView2Async();

            // Build the session blob the dashboard expects, then expose it as
            // window.CMNative before any document script runs.
            var payload = new Dictionary<string, object?> { ["page"] = "fitness" };
            var s = AccountStore.Load();
            if (s != null)
            {
                payload["access_token"] = s.AccessToken;
                payload["refresh_token"] = s.RefreshToken;
            }
            // Serialize twice: once to the JSON the page parses, once more to
            // embed it safely as a JS string literal.
            var inner = JsonSerializer.Serialize(payload);
            var script = "window.CMNative={get:function(){return " + JsonSerializer.Serialize(inner) + ";}};";
            await FitnessWeb.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(script);

            FitnessWeb.CoreWebView2.Navigate(FitnessUrl);
            _fitnessReady = true;
        }
        catch (Exception ex)
        {
            // WebView2 runtime missing or failed — fall back to the hint.
            _logger.Info($"تعذّر فتح اللياقة والتغذية: {ex.Message}");
            FitnessWeb.Visibility = Visibility.Collapsed;
            FitnessSignInHint.Visibility = Visibility.Visible;
        }
    }
}
