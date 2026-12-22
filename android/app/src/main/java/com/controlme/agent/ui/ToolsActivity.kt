package com.controlme.agent.ui

import android.content.Context
import android.graphics.Bitmap
import android.os.Bundle
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import com.controlme.agent.data.AccountStore
import org.json.JSONObject
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView

/**
 * «لوحتي» — the full console INSIDE the device app. It loads the same
 * tested web dashboard in a WebView (JavaScript + DOM storage on, so
 * sign-in and local state work), so after signing in with her own
 * account the owner can link her devices, see each device's usage, and
 * use the personal tools (tasks, exercises, focus, notes, sleep,
 * planner) — all without leaving the app.
 *
 * The WebView only shows the web app; it adds no native device control
 * of its own, and the on-device blocking/limits service keeps running
 * in the background regardless.
 */
class ToolsActivity : ComponentActivity() {

    companion object {
        const val TOOLS_URL = "https://controlme-dashboard.vercel.app/"
        /** Optional: open the dashboard straight on a section, e.g. "fitness". */
        const val EXTRA_PAGE = "cm_page"
    }

    private var webView: WebView? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val prefs = getSharedPreferences("controlme", Context.MODE_PRIVATE)
        val themeId = AppThemeId.from(prefs.getString("cm_theme", null))
        // Hand the dashboard the owner session (if she signed in on the
        // account screen) + the landing section, so the embedded view opens
        // already signed-in on the right page — no second login. The blob is
        // exposed as window.CMNative and never travels in the URL.
        val page = intent.getStringExtra(EXTRA_PAGE)
        val sess = AccountStore.load(this)
        val sessionJson = JSONObject().apply {
            if (sess != null) {
                put("access_token", sess.accessToken)
                put("refresh_token", sess.refreshToken)
            }
            if (!page.isNullOrBlank()) put("page", page)
        }.toString()
        setContent {
            AppTheme(themeId) {
                ToolsScreen(
                    sessionJson = sessionJson,
                    onWebView = { webView = it },
                    onClose = { finish() }
                )
            }
        }
    }

    override fun onDestroy() {
        // Let the WebView tear down cleanly to avoid leaking its context.
        webView?.apply {
            (parent as? ViewGroup)?.removeView(this)
            destroy()
        }
        webView = null
        super.onDestroy()
    }
}

/** Bridge the native owner session into the embedded dashboard. */
private class CMNativeBridge(private val json: String) {
    @JavascriptInterface fun get(): String = json
}

@Composable
private fun ToolsScreen(sessionJson: String, onWebView: (WebView) -> Unit, onClose: () -> Unit) {
    var loading by remember { mutableStateOf(true) }
    var progress by remember { mutableStateOf(0) }
    var failed by remember { mutableStateOf(false) }
    var canGoBack by remember { mutableStateOf(false) }
    var view by remember { mutableStateOf<WebView?>(null) }
    var reloadKey by remember { mutableStateOf(0) }

    // Hardware/gesture back: step through the web history first, leave last.
    BackHandler(enabled = canGoBack) { view?.goBack() }

    Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Column(Modifier.fillMaxSize()) {
            // Slim top bar: title + close.
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text("لوحتي", style = MaterialTheme.typography.titleLarge, modifier = Modifier.weight(1f))
                TextButton(onClick = onClose) { Text("رجوع") }
            }
            if (loading && progress in 1..99) {
                LinearProgressIndicator(
                    progress = { progress / 100f },
                    modifier = Modifier.fillMaxWidth()
                )
            }

            Box(Modifier.fillMaxSize()) {
                if (failed) {
                    ToolsError(onRetry = { failed = false; loading = true; reloadKey++ })
                } else {
                    AndroidView(
                        modifier = Modifier.fillMaxSize(),
                        factory = { ctx ->
                            WebView(ctx).apply {
                                layoutParams = ViewGroup.LayoutParams(
                                    ViewGroup.LayoutParams.MATCH_PARENT,
                                    ViewGroup.LayoutParams.MATCH_PARENT
                                )
                                @Suppress("SetJavaScriptEnabled")
                                settings.javaScriptEnabled = true
                                settings.domStorageEnabled = true
                                settings.databaseEnabled = true
                                settings.loadWithOverviewMode = true
                                settings.useWideViewPort = true
                                settings.mediaPlaybackRequiresUserGesture = true
                                webChromeClient = object : WebChromeClient() {
                                    override fun onProgressChanged(v: WebView?, newProgress: Int) {
                                        progress = newProgress
                                    }
                                }
                                webViewClient = object : WebViewClient() {
                                    override fun onPageStarted(v: WebView?, url: String?, favicon: Bitmap?) {
                                        loading = true
                                    }
                                    override fun onPageFinished(v: WebView?, url: String?) {
                                        loading = false
                                        canGoBack = v?.canGoBack() == true
                                    }
                                    override fun onReceivedError(
                                        v: WebView?,
                                        request: WebResourceRequest?,
                                        error: WebResourceError?
                                    ) {
                                        // Only the main page failing is worth a full error screen.
                                        if (request?.isForMainFrame == true) { failed = true; loading = false }
                                    }
                                }
                                // Available to page scripts before boot, so the
                                // dashboard can sign in with the owner session.
                                addJavascriptInterface(CMNativeBridge(sessionJson), "CMNative")
                                view = this
                                onWebView(this)
                                loadUrl(ToolsActivity.TOOLS_URL)
                            }
                        },
                        update = { wv ->
                            // reloadKey changes only on an explicit retry.
                            if (reloadKey > 0 && wv.url == null) wv.loadUrl(ToolsActivity.TOOLS_URL)
                        }
                    )
                    if (loading && progress == 0) {
                        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                            CircularProgressIndicator()
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ToolsError(onRetry: () -> Unit) {
    Column(
        Modifier.fillMaxSize().padding(28.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Text(
            "مش قادرين نفتح اللوحة دلوقتي",
            style = MaterialTheme.typography.titleMedium,
            textAlign = TextAlign.Center
        )
        Spacer(Modifier.height(8.dp))
        Text(
            "اتأكدي إن النت شغّال وجرّبي تاني.",
            style = MaterialTheme.typography.bodyMedium,
            color = LocalStatus.current.muted,
            textAlign = TextAlign.Center
        )
        Spacer(Modifier.height(16.dp))
        TextButton(onClick = onRetry) { Text("جرّبي تاني") }
    }
}
