package com.controlme.agent

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.AlarmClock
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.addCallback
import androidx.activity.result.contract.ActivityResultContracts
import com.controlme.agent.data.AccountStore
import com.controlme.agent.data.DeviceTokenStore
import com.controlme.agent.data.SupabaseClient
import com.controlme.agent.service.Alarms
import com.controlme.agent.service.AppIcons
import com.controlme.agent.service.CommandExecutor
import com.controlme.agent.service.CommandService
import com.controlme.agent.service.AppBlocker
import com.controlme.agent.service.SiteLog
import com.controlme.agent.service.UsageTracker
import com.controlme.agent.ui.Dictation
import com.controlme.agent.ui.Look
import com.controlme.agent.ui.Reply
import com.controlme.agent.ui.WebHost
import org.json.JSONArray
import org.json.JSONObject

/** The window. Everything on screen is /app-ui; this answers what it asks. */
class MainActivity : ComponentActivity() {
    companion object { const val EXTRA_FIX_USAGE = "fix_usage" }

    private lateinit var host: WebHost
    private lateinit var perms: Permissions
    private lateinit var speech: Dictation
    private val prefs by lazy { getSharedPreferences("controlme", Context.MODE_PRIVATE) }
    private val client by lazy { SupabaseClient({ DeviceTokenStore.load(this) }) }
    @Volatile private var pairing: SupabaseClient.PairStart? = null
    private var waiting: ((Boolean) -> Unit)? = null
    private val ask = registerForActivityResult(ActivityResultContracts.RequestPermission()) { ok -> waiting?.invoke(ok); waiting = null }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        bars()
        perms = Permissions(this) { notifications() }
        host = WebHost(this, ::handle)
        speech = Dictation(this) { host.event("dictate", it) }
        setContentView(host.web)
        onBackPressedDispatcher.addCallback(this) { host.back { used -> if (!used) moveTaskToBack(true) } }
        // The phone may have killed the background part; opening restarts it.
        if (DeviceTokenStore.hasToken(this)) runCatching { CommandService.start(this) }
        Alarms.schedule(this)
        host.start()
        if (savedInstanceState == null) fixUsage(intent)
    }

    private fun bars() = Look.bars(this, if (Look.dark(this)) 0xFF232152.toInt() else 0xFFFFFFFF.toInt())
    override fun onConfigurationChanged(c: Configuration) { super.onConfigurationChanged(c); host.event("dark", JSONObject().put("dark", Look.phoneIsDark(this))) }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent); fixUsage(intent)
        intent.getStringExtra("open")?.let { host.event("open", JSONObject().put("page", it)) }
    }
    private fun fixUsage(i: Intent?) { if (i?.getBooleanExtra(EXTRA_FIX_USAGE, false) == true && !UsageTracker.hasAccess(this)) perms.open("usage") }
    override fun onResume() { super.onResume(); host.web.onResume(); host.event("resume") }
    override fun onPause() { speech.stop(); host.web.onPause(); super.onPause() }
    override fun onDestroy() { speech.cancel(); host.destroy(); super.onDestroy() }

    private fun request(permission: String, done: (Boolean) -> Unit) = runOnUiThread {
        if (checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED) done(true)
        else { waiting?.invoke(false); waiting = done; ask.launch(permission) }
    }

    private fun notifications() {
        if (Build.VERSION.SDK_INT < 33) return
        val asked = prefs.getBoolean("notif_asked", false)
        if (asked && !shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS)) perms.notificationSettings()
        else { prefs.edit().putBoolean("notif_asked", true).apply(); request(Manifest.permission.POST_NOTIFICATIONS) { host.event("resume") } }
    }

    private fun ok(v: Boolean = true) = JSONObject().put("ok", v)

    /** Runs on a background thread. */
    private fun handle(name: String, args: JSONObject, reply: Reply) {
        when (name) {
            "info" -> reply(JSONObject().put("platform", "android").put("version", BuildConfig.VERSION_NAME)
                .put("url", BuildConfig.SUPABASE_URL).put("anon", BuildConfig.SUPABASE_ANON_KEY)
                .put("session", AccountStore.load(this)).put("dark", Look.phoneIsDark(this)).put("open", intent?.getStringExtra("open") ?: ""))
            "session.set" -> { AccountStore.save(this, args.optString("session")); reply(ok()) }
            "status" -> reply(status())
            "usage" -> reply(JSONObject().put("days", usage(args.optInt("days", 7))))
            "keepOn" -> { val on = args.optBoolean("on"); runOnUiThread { if (on) window.addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) else window.clearFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) }; reply(ok()) }
            "daily.set" -> { args.optJSONObject("daily")?.let { com.controlme.agent.service.Daily.set(this, it) }; reply(ok()) }
            "widget.pin" -> reply(ok(com.controlme.agent.ui.DayWidget.pin(this)))
            "update" -> {
                com.controlme.agent.service.Updater.result = { host.event("update", JSONObject().put("state", it)) }
                val e = runCatching { com.controlme.agent.service.Updater.run(this, args.optString("url"), args.optString("sha")) { p -> host.event("update", JSONObject().put("pct", p)) } }.getOrDefault("failed")
                reply(ok(e.isEmpty()).put("error", e))
            }
            "timeline" -> reply(UsageTracker.timeline(this, args.optInt("days", 7).coerceIn(1, 8)))
            "sites" -> reply(JSONObject().put("on", SiteLog.isOn(this)).put("can", AppBlocker.instance != null).put("days", SiteLog.read(this, args.optInt("days", 30))))
            "sites.set" -> { SiteLog.setOn(this, args.optBoolean("on")); reply(ok()) }
            "sites.clear" -> { SiteLog.clear(this); reply(ok()) }
            "theme" -> { Look.set(this, args.optBoolean("dark")); runOnUiThread { bars(); host.web.setBackgroundColor(Look.background(this)) }; reply(ok()) }
            "icons" -> { val k = args.optJSONArray("keys") ?: JSONArray(); val out = JSONObject()
                for (i in 0 until k.length()) AppIcons.pngFor(this, k.getString(i))?.let { out.put(k.getString(i), it) }; reply(out) }
            "perm.open" -> runOnUiThread { perms.open(args.optString("key")); reply(ok()) }
            "perm.camera" -> request(Manifest.permission.CAMERA) { reply(ok(it)) }
            "link.begin" -> linkBegin(reply)
            "link.finish" -> linkFinish(reply)
            "alarms.set" -> { Alarms.fromApp(this, args.optJSONArray("alarms") ?: JSONArray(), args.optBoolean("pending")); reply(ok()) }
            "alarm.fired.ack" -> { val k = args.optJSONArray("ids") ?: JSONArray(); Alarms.forgetFired(this, (0 until k.length()).map { k.getString(it) }.toSet()); reply(ok()) }
            "alarm.test" -> { args.optJSONObject("alarm")?.let { Alarms.ring(this, it, 0, true) }; reply(ok()) }
            "alarm.system" -> { systemClock(args); reply(ok()) }
            "dictate.start" -> if (!speech.available()) reply(ok(false).put("error", "محتاج تطبيق جوجل على الموبايل عشان الكلام يتكتب."))
                else request(Manifest.permission.RECORD_AUDIO) { yes -> if (yes) speech.start(); reply(if (yes) ok() else ok(false).put("error", "اسمح بالمايك من إعدادات التطبيق.")) }
            "dictate.stop" -> runOnUiThread { speech.stop(); reply(ok()) }
            "share" -> { val i = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, args.optString("text"))
                reply(ok(runCatching { startActivity(Intent.createChooser(i, null)) }.isSuccess)) }
            "open" -> { val u = Uri.parse(args.optString("url")); reply(ok(u.scheme == "https" && runCatching { startActivity(Intent(Intent.ACTION_VIEW, u)) }.isSuccess)) }
            else -> reply(null)
        }
    }

    private fun status(): JSONObject = JSONObject()
        .put("linked", DeviceTokenStore.hasToken(this)).put("rejected", prefs.getBoolean("token_rejected", false))
        .put("device_id", prefs.getString("device_id", "")).put("perms", perms.list())
        .put("fired", JSONArray(Alarms.fired(this)))
        .put("widget", JSONObject().put("can", com.controlme.agent.ui.DayWidget.canPin(this)).put("have", com.controlme.agent.ui.DayWidget.count(this) > 0))

    private fun usage(days: Int): JSONArray {
        val out = JSONArray()
        if (!UsageTracker.hasAccess(this)) return out
        for (ago in 0 until days.coerceIn(1, 7)) {
            val snap = UsageTracker.snapshotFor(this, ago); val apps = JSONArray()
            UsageTracker.appsOf(this, snap).forEach { apps.put(JSONObject().put("key", it.pkg).put("label", it.label).put("seconds", it.seconds).put("opens", it.opens)) }
            out.put(JSONObject().put("day", UsageTracker.dayString(ago)).put("apps", apps)
                .put("unlocks", snap.unlocks).put("first_use", snap.firstUseMs).put("last_use", snap.lastUseMs).put("hourly", JSONArray(snap.hourly))
                .put("opens", JSONObject(snap.opens as Map<*, *>)).put("blocked", JSONObject(UsageTracker.blockedOn(this, UsageTracker.dayString(ago)) as Map<*, *>)))
        }
        return out
    }

    // ---- linking: the signed-in page claims the code itself, so nobody types it ----
    private fun linkBegin(reply: Reply) {
        // Another account must not be a way around someone's lock.
        if (DeviceTokenStore.hasToken(this) && !prefs.getBoolean("token_rejected", false) && CommandExecutor(this).partnerActive()) { reply(ok(false)); return }
        @SuppressLint("HardwareIds") val id = Settings.Secure.getString(contentResolver, Settings.Secure.ANDROID_ID).orEmpty()
        val hw = java.security.MessageDigest.getInstance("SHA-256").digest("mahameho:$id".toByteArray()).joinToString("") { "%02x".format(it) }.take(40)
        val p = client.pairStart("${Build.MANUFACTURER.replaceFirstChar { it.uppercase() }} ${Build.MODEL}", "Android ${Build.VERSION.RELEASE}", hw)
        pairing = p
        val label = Settings.Global.getString(contentResolver, Settings.Global.DEVICE_NAME)?.takeIf { it.isNotBlank() } ?: Build.MODEL
        reply(if (p == null) ok(false) else ok().put("code", p.code).put("name", label.take(60)))
    }

    private fun linkFinish(reply: Reply) {
        val p = pairing ?: run { reply(ok(false)); return }
        client.pairApprove(p.pairingId, p.pairSecret)
        repeat(8) {
            val s = runCatching { client.pairStatus(p.pairingId, p.pairSecret) }.getOrNull()
            if (s?.token != null) {
                CommandExecutor(this).clearAll()
                // Another account: what the last one did here is not theirs to see.
                val before = prefs.getString("device_id", "").orEmpty()
                if (before.isNotEmpty() && before != s.deviceId) UsageTracker.startFrom(this, System.currentTimeMillis())
                DeviceTokenStore.save(this, s.token)
                prefs.edit().putString("device_id", s.deviceId ?: "").putBoolean("token_rejected", false).remove("usage_upload_attempt_at").remove("apps_hash").apply()
                pairing = null
                runCatching { CommandService.triggerPoll(this) }
                reply(ok()); return
            }
            Thread.sleep(1_000)
        }
        reply(ok(false))
    }

    /** Also set it in the phone's own clock, which can switch a powered-off phone on. */
    private fun systemClock(a: JSONObject) {
        val i = Intent(AlarmClock.ACTION_SET_ALARM).putExtra(AlarmClock.EXTRA_HOUR, a.optInt("hour")).putExtra(AlarmClock.EXTRA_MINUTES, a.optInt("minute"))
            .putExtra(AlarmClock.EXTRA_MESSAGE, a.optString("label")).putExtra(AlarmClock.EXTRA_SKIP_UI, true)
        val d = a.optJSONArray("days") ?: JSONArray()
        // ours Mon=1..Sun=7 -> Calendar Sun=1..Sat=7
        if (d.length() > 0) i.putExtra(AlarmClock.EXTRA_DAYS, ArrayList((0 until d.length()).map { d.getInt(it) % 7 + 1 }))
        runOnUiThread { runCatching { startActivity(i) } }
    }
}
