package com.controlme.agent.ui

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.pm.PackageManager
import android.os.Handler
import android.os.Looper
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import org.json.JSONObject
import java.util.concurrent.Executors

/** Light or dark, as chosen in the page; remembered so the window opens in it. */
object Look {
    private fun prefs(c: android.content.Context) = c.getSharedPreferences("controlme", android.content.Context.MODE_PRIVATE)
    fun dark(c: android.content.Context) = prefs(c).getBoolean("look_dark", true)
    fun set(c: android.content.Context, dark: Boolean) = prefs(c).edit().putBoolean("look_dark", dark).apply()
    fun background(c: android.content.Context) = if (dark(c)) 0xFF141230.toInt() else 0xFFF3F4FB.toInt()
    fun phoneIsDark(c: android.content.Context) = (c.resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) == android.content.res.Configuration.UI_MODE_NIGHT_YES
    @Suppress("DEPRECATION") fun bars(a: Activity, bottom: Int) {
        val light = !dark(a); a.window.statusBarColor = background(a); a.window.navigationBarColor = bottom
        androidx.core.view.WindowCompat.getInsetsController(a.window, a.window.decorView).apply { isAppearanceLightStatusBars = light; isAppearanceLightNavigationBars = light }
    }
}

typealias Reply = (JSONObject?) -> Unit

/**
 * Shows the app's screens. They live in /app-ui, are packed inside the app
 * (nothing is loaded from a website) and are the same files the Windows app
 * shows. The page asks for things with CMNative.post({id, name, args});
 * [handle] runs off the main thread and answers once.
 */
@SuppressLint("SetJavaScriptEnabled")
class WebHost(private val activity: Activity, private val handle: (String, JSONObject, Reply) -> Unit) {
    companion object { private const val ORIGIN = "https://mahameho.app.local/" }

    private val main = Handler(Looper.getMainLooper())
    private val pool = Executors.newFixedThreadPool(3)
    val web = WebView(activity)

    init {
        if (com.controlme.agent.BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true) // test builds only
        web.setBackgroundColor(Look.background(activity))
        web.settings.apply {
            javaScriptEnabled = true; domStorageEnabled = true
            allowFileAccess = false; allowContentAccess = false
            mediaPlaybackRequiresUserGesture = false
            textZoom = (activity.resources.configuration.fontScale * 100).toInt().coerceIn(85, 130)
        }
        web.isVerticalScrollBarEnabled = false
        web.overScrollMode = WebView.OVER_SCROLL_NEVER
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(v: WebView, r: WebResourceRequest) = true // our page never leaves
            override fun shouldInterceptRequest(v: WebView, r: WebResourceRequest): WebResourceResponse? {
                val u = r.url.toString()
                if (!u.startsWith(ORIGIN)) return null
                val name = (r.url.path ?: "/").trimStart('/').ifEmpty { "index.html" }
                val type = when (name.substringAfterLast('.')) {
                    "html" -> "text/html"; "js" -> "text/javascript"; "css" -> "text/css"; "woff2" -> "font/woff2"; "png" -> "image/png"; else -> "application/octet-stream"
                }
                val body = runCatching { activity.assets.open("ui/$name") }.getOrNull()
                    ?: return WebResourceResponse("text/plain", "utf-8", 404, "Not found", emptyMap(), "".byteInputStream())
                return WebResourceResponse(type, "utf-8", 200, "OK", mapOf("Cache-Control" to "no-store"), body)
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(r: PermissionRequest) {
                val camera = PermissionRequest.RESOURCE_VIDEO_CAPTURE
                if (camera in r.resources && activity.checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) r.grant(arrayOf(camera))
                else r.deny()
            }
        }
        web.addJavascriptInterface(Bridge(), "CMNative")
    }

    fun start() = web.loadUrl(ORIGIN)

    private inner class Bridge {
        @JavascriptInterface fun post(message: String) {
            val m = runCatching { JSONObject(message) }.getOrNull() ?: return
            val id = m.optLong("id")
            runCatching { pool.execute {
                val reply: Reply = { v -> js("CM.reply($id," + (v ?: JSONObject()) + ")") }
                runCatching { handle(m.optString("name"), m.optJSONObject("args") ?: JSONObject(), reply) }
                    .onFailure { reply(JSONObject().put("error", "native")) }
            } }
        }
    }

    fun event(name: String, data: JSONObject = JSONObject()) = js("window.CM&&CM.event(${JSONObject.quote(name)},$data)")
    /** Did the page use the back button itself? */
    fun back(done: (Boolean) -> Unit) = web.evaluateJavascript("window.CM&&CM.back?CM.back():false") { done(it == "true") }

    // U+2028/9 are fine in JSON but end a line in older JavaScript.
    private fun js(code: String) {
        main.post { runCatching { web.evaluateJavascript(code.replace("\u2028", "\\u2028").replace("\u2029", "\\u2029"), null) } }
    }

    fun destroy() { pool.shutdown(); main.removeCallbacksAndMessages(null); web.stopLoading(); web.destroy() }
}
