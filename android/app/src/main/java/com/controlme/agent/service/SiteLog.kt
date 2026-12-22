package com.controlme.agent.service

import android.content.Context
import android.os.PowerManager
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * Which sites were open in a browser, for «التحليلات». Kept in a file on this
 * phone for [KEEP_DAYS] days and never uploaded: not to the server, not to the
 * person who locks apps. Needs the accessibility service (the only way Android
 * lets an app see a browser's address bar) and stops when switched off.
 */
object SiteLog {
    private const val KEEP_DAYS = 30
    private const val MAX_STEP_MS = 6_000L
    private const val PREF_OFF = "sites_off"

    /** Browser -> the name of its address bar. */
    private val BARS = mapOf(
        "com.android.chrome" to "url_bar", "com.chrome.beta" to "url_bar", "com.chrome.dev" to "url_bar", "com.chrome.canary" to "url_bar",
        "com.microsoft.emmx" to "url_bar", "com.brave.browser" to "url_bar", "com.kiwibrowser.browser" to "url_bar",
        "com.sec.android.app.sbrowser" to "location_bar_edit_text", "org.mozilla.firefox" to "mozac_browser_toolbar_url_view",
        "com.opera.browser" to "url_field", "com.opera.mini.native" to "url_field", "com.duckduckgo.mobile.android" to "omnibarTextInput",
        "com.mi.globalbrowser" to "url", "com.android.browser" to "url")

    private val lock = Any()
    private var days: JSONObject? = null // day -> "app\nsite" -> {s, v, p:{title: seconds}}
    private var dirty = false
    private var savedAt = 0L
    private var lastTick = 0L
    private var app = ""
    private var site: String? = null
    private var counted = ""

    private fun prefs(c: Context) = c.getSharedPreferences("controlme", Context.MODE_PRIVATE)
    fun isOn(c: Context) = !prefs(c).getBoolean(PREF_OFF, false)
    fun setOn(c: Context, on: Boolean) = prefs(c).edit().putBoolean(PREF_OFF, !on).apply()
    private fun file(c: Context) = File(c.filesDir, "sites.json")
    private fun load(c: Context) = days ?: runCatching { JSONObject(file(c).readText()) }.getOrDefault(JSONObject()).also { days = it }

    /** Called every few seconds by the accessibility service. */
    fun tick(c: Context, power: PowerManager, root: () -> AccessibilityNodeInfo?) {
        val now = android.os.SystemClock.elapsedRealtime(); val step = now - lastTick; lastTick = now
        if (!power.isInteractive || !isOn(c)) { app = ""; counted = ""; save(c); return }
        val r = root() ?: return
        val pkg = r.packageName?.toString() ?: return
        val bar = BARS[pkg]
        if (bar == null) { app = ""; counted = ""; save(c); return }
        if (pkg != app) { app = pkg; site = null }
        if (find(r, "$pkg:id/location_bar_incognito_badge") != null || find(r, "$pkg:id/incognito_badge") != null) { counted = ""; return }
        // No bar (a full-screen video, scrolled away) or typing in it: still the same site.
        val node = find(r, "$pkg:id/$bar")
        if (node != null && !node.isFocused) site = SiteName.of(node.text?.toString())
        val s = site ?: run { counted = ""; return }
        if (step !in 1..MAX_STEP_MS) return
        synchronized(lock) {
            val day = load(c).let { all -> all.optJSONObject(UsageTracker.todayString()) ?: JSONObject().also { all.put(UsageTracker.todayString(), it) } }
            val key = "$pkg\n$s"
            val e = day.optJSONObject(key) ?: JSONObject().put("p", JSONObject()).also { if (day.length() < 400) day.put(key, it) }
            e.put("s", e.optDouble("s", 0.0) + step / 1000.0)
            if (counted != key) { counted = key; e.put("v", e.optInt("v") + 1) }
            val title = title(r)?.take(140)
            val p = e.getJSONObject("p")
            if (!title.isNullOrBlank() && (p.has(title) || p.length() < 100)) p.put(title, p.optDouble(title, 0.0) + step / 1000.0)
            dirty = true
        }
        if (now - savedAt > 30_000L) save(c)
    }

    private fun find(r: AccessibilityNodeInfo, id: String) = runCatching { r.findAccessibilityNodeInfosByViewId(id).firstOrNull() }.getOrNull()

    /** The page's title is the name of the browser's web view. Looks at the
     *  browser's own frame only, never inside the page. */
    private fun title(root: AccessibilityNodeInfo): String? = runCatching {
        val q = ArrayDeque(listOf(root)); var seen = 0
        while (q.isNotEmpty() && seen++ < 80) {
            val n = q.removeFirst()
            if (n.className == "android.webkit.WebView") return@runCatching (n.text ?: n.contentDescription)?.toString()?.trim()
            for (i in 0 until n.childCount) n.getChild(i)?.let { q.addLast(it) }
        }
        null
    }.getOrNull()

    fun save(c: Context) = synchronized(lock) {
        if (!dirty) return@synchronized
        val all = load(c); val oldest = UsageTracker.dayString(KEEP_DAYS)
        all.keys().asSequence().toList().filter { it < oldest }.forEach { all.remove(it) }
        val f = file(c); val tmp = File(f.path + ".new")
        runCatching { tmp.writeText(all.toString()); tmp.renameTo(f) }
        dirty = false; savedAt = android.os.SystemClock.elapsedRealtime()
    }

    fun clear(c: Context) = synchronized(lock) { days = JSONObject(); dirty = false; counted = ""; file(c).delete(); Unit }

    fun read(c: Context, count: Int): JSONArray = synchronized(lock) {
        val all = load(c); val out = JSONArray()
        for (ago in 0 until count.coerceIn(1, KEEP_DAYS)) {
            val day = UsageTracker.dayString(ago); val d = all.optJSONObject(day) ?: continue; val items = JSONArray()
            for (k in d.keys()) {
                val e = d.getJSONObject(k); val p = e.optJSONObject("p") ?: JSONObject(); val pages = JSONArray()
                for (t in p.keys()) pages.put(JSONObject().put("t", t).put("s", p.optDouble(t, 0.0).toInt()))
                items.put(JSONObject().put("app", k.substringBefore('\n')).put("site", k.substringAfter('\n')).put("seconds", e.optDouble("s", 0.0).toInt()).put("visits", e.optInt("v")).put("pages", pages))
            }
            out.put(JSONObject().put("day", day).put("items", items))
        }
        out
    }
}
