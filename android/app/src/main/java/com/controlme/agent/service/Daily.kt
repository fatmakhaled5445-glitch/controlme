package com.controlme.agent.service

import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.PowerManager
import android.provider.Settings
import androidx.core.app.NotificationCompat
import com.controlme.agent.ControlMeApp
import com.controlme.agent.MainActivity
import com.controlme.agent.ui.DayWidget
import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar

/**
 * What the app does by itself during the day: says when the goal is nearly
 * used up, asks for five minutes in the evening, says when something stopped
 * working, and keeps the home-screen widget right.
 *
 * The facts arrive as one small object, from the screens at once and from the
 * server with every rule sync: {goal, others, next, left, done, evening_on,
 * evening_min, goal_on, pauses: [{label, keys}], quiet: [{id, name, seen}]}.
 */
object Daily {
    private const val KEY = "daily"
    private const val STOPPED_ID = 2
    private const val GOAL_ID = 21
    private const val EVENING_ID = 22
    private const val QUIET_ID = 23
    private const val WATER_ID = 24
    private const val REMIND_AT = "remind_at"
    /** A reminder this late is no longer one. */
    private const val LATE_MS = 2 * 3_600_000L

    private fun prefs(c: Context) = c.getSharedPreferences("controlme", Context.MODE_PRIVATE)
    fun data(c: Context): JSONObject = runCatching { JSONObject(prefs(c).getString(KEY, "{}")!!) }.getOrDefault(JSONObject())
    fun set(c: Context, d: JSONObject) {
        // The screens do not know about quiet devices in the same words; keep the last.
        val old = data(c); if (!d.has("quiet") && old.has("quiet")) d.put("quiet", old.get("quiet"))
        prefs(c).edit().putString(KEY, d.put("day", UsageTracker.todayString()).toString()).apply()
        runCatching { remind(c, d) }
        DayWidget.refresh(c)
    }

    fun spoken(sec: Long): String { val h = sec / 3600; val m = sec % 3600 / 60; return if (h > 0 && m > 0) "${h}س ${m}د" else if (h > 0) "${h}س" else "${m}د" }

    /** Seconds used today on all devices. What others used is a few minutes old. */
    fun usedToday(c: Context, d: JSONObject): Long =
        UsageTracker.snapshot(c).seconds.values.sum() + (if (d.optString("day") == UsageTracker.todayString()) d.optLong("others") else 0L)

    /** About three times a minute, from [CommandService]. */
    fun tick(c: Context) {
        runCatching { stopped(c) }
        val d = data(c)
        runCatching { goal(c, d) }
        runCatching { evening(c, d) }
        runCatching { remind(c, d) }
        runCatching { water(c, d) }
        runCatching { quiet(c, d) }
        runCatching { DayWidget.refresh(c) }
    }

    private fun once(c: Context, key: String, value: String): Boolean {
        if (prefs(c).getString(key, "") == value) return false
        prefs(c).edit().putString(key, value).apply(); return true
    }

    private fun notify(c: Context, id: Int, title: String, text: String, open: String) {
        val pi = PendingIntent.getActivity(c, id, Intent(c, MainActivity::class.java).putExtra("open", open).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        c.getSystemService(NotificationManager::class.java).notify(id, NotificationCompat.Builder(c, ControlMeApp.ALERTS_ID)
            .setSmallIcon(com.controlme.agent.R.drawable.ic_note).setContentTitle(title).setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text)).setContentIntent(pi).setAutoCancel(true).build())
    }

    private fun goal(c: Context, d: JSONObject) {
        val lim = d.optLong("goal") * 60; if (lim <= 0 || !d.optBoolean("goal_on", true)) return
        if (!c.getSystemService(PowerManager::class.java).isInteractive) return
        val left = lim - usedToday(c, d); val day = UsageTracker.todayString() + ":$lim"
        val early = minOf(1800L, lim / 4)
        if (left <= 0) { if (once(c, "goal_told", "$day:2")) notify(c, GOAL_ID, "هدف النهارده خلص", "استخدمت ${spoken(lim - left)} من ${spoken(lim)}.", "habits") }
        else if (left <= early && prefs(c).getString("goal_told", "") != "$day:2" && once(c, "goal_told", "$day:1"))
            notify(c, GOAL_ID, "فاضلك ${spoken(maxOf(60L, left))}", "وتوصل لهدف النهارده، ${spoken(lim)}.", "habits")
    }

    private fun evening(c: Context, d: JSONObject) {
        if (!d.has("evening_min") || !d.optBoolean("evening_on", true)) return
        val now = Calendar.getInstance().let { it.get(Calendar.HOUR_OF_DAY) * 60 + it.get(Calendar.MINUTE) }; val at = d.getInt("evening_min")
        if (now < at || now >= at + 120 || !once(c, "evening_told", UsageTracker.todayString())) return
        val done = if (d.optString("day") == UsageTracker.todayString()) d.optInt("done") else 0; val left = d.optInt("left")
        val a = when { done == 0 -> ""; done == 1 -> "خلصت مهمة"; done == 2 -> "خلصت مهمتين"; done <= 10 -> "خلصت $done مهام"; else -> "خلصت $done مهمة" }
        val b = if (left > 0) "فاضل $left" else ""
        notify(c, EVENING_ID, "يومك خلص", listOf(a, b).filter { it.isNotEmpty() }.joinToString("، ").ifEmpty { "رتّب بكرة في دقيقة" }, "evening")
    }

    /**
     * Tasks with an hour. Says the ones that are due and wakes the phone for
     * the next one, so a phone asleep on the table is not late.
     */
    @Synchronized fun remind(c: Context, d: JSONObject = data(c)) {
        val list = d.optJSONArray("remind") ?: JSONArray(); val now = System.currentTimeMillis(); val p = prefs(c)
        val told = p.getStringSet("remind_told", emptySet()).orEmpty(); val fresh = told.filter { (it.substringAfterLast('@').toLongOrNull() ?: 0L) > now - 86_400_000L }.toMutableSet()
        var next = 0L
        for (i in 0 until list.length()) {
            val x = list.getJSONObject(i); val at = x.optLong("at"); val key = x.optString("id") + "@" + at
            if (at > now) { if (next == 0L || at < next) next = at; continue }
            if (now - at < LATE_MS && fresh.add(key)) notify(c, 1000 + (x.optString("id").hashCode() and 0xffff), x.optString("title"), "مهمة ميعادها دلوقتي", "tasks")
        }
        if (fresh != told) p.edit().putStringSet("remind_told", fresh).apply()
        val am = c.getSystemService(android.app.AlarmManager::class.java)
        val pi = PendingIntent.getBroadcast(c, 79, Intent(c, RemindReceiver::class.java), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        if (next == 0L) { if (p.getLong(REMIND_AT, 0L) != 0L) { am.cancel(pi); p.edit().putLong(REMIND_AT, 0L).apply() }; return }
        if (p.getLong(REMIND_AT, 0L) == next && booted == android.os.Process.myPid()) return // already set by this run
        booted = android.os.Process.myPid(); p.edit().putLong(REMIND_AT, next).apply()
        runCatching { if (Alarms.canBeExact(c)) am.setExactAndAllowWhileIdle(android.app.AlarmManager.RTC_WAKEUP, next, pi) else am.setAndAllowWhileIdle(android.app.AlarmManager.RTC_WAKEUP, next, pi) }
            .onFailure { runCatching { am.setAndAllowWhileIdle(android.app.AlarmManager.RTC_WAKEUP, next, pi) } }
    }
    private var booted = 0

    /** Every two hours of the day without a glass, while the phone is in use. */
    private fun water(c: Context, d: JSONObject) {
        val w = d.optJSONObject("water") ?: return; if (!w.optBoolean("on")) return
        val k = Calendar.getInstance(); if (k.get(Calendar.HOUR_OF_DAY) !in 10..21 || !c.getSystemService(PowerManager::class.java).isInteractive) return
        val same = d.optString("day") == UsageTracker.todayString(); val cups = if (same) w.optInt("cups") else 0; val of = w.optInt("of", 8); if (cups >= of) return
        k.set(Calendar.HOUR_OF_DAY, 8); k.set(Calendar.MINUTE, 0); val now = System.currentTimeMillis()
        if (now - maxOf(k.timeInMillis, if (same) w.optLong("last") else 0L, prefs(c).getLong("water_told", 0L)) < 2 * 3_600_000L) return
        prefs(c).edit().putLong("water_told", now).apply()
        notify(c, WATER_ID, "اشرب مياه", "شربت $cups من $of النهارده.", "food")
    }

    private fun quiet(c: Context, d: JSONObject) {
        val q = d.optJSONArray("quiet") ?: return; if (q.length() == 0) return
        val names = (0 until q.length()).map { q.getJSONObject(it) }
        if (once(c, "quiet_told", names.joinToString { it.optString("id") + it.optString("seen") }))
            notify(c, QUIET_ID, names.joinToString(" و") { "«${it.optString("name")}»" } + " ما بعتش أرقام من يومين", "افتح محاميحو عليه عشان الحساب والقفل يفضلوا شغالين.", "devices")
    }

    /** Something the app needs was switched off: say so, once per change. */
    private fun stopped(c: Context) {
        val p = prefs(c); val out = ArrayList<String>()
        if (!UsageTracker.hasAccess(c)) out += "حساب الاستخدام"
        val d = data(c); val locks = CommandExecutor(c).hasLocks() || (d.optJSONArray("pauses")?.length() ?: 0) > 0
        val alarms = Alarms.list(c).any { it.optBoolean("enabled") && it.optBoolean("on_phone", true) }
        if (!Settings.canDrawOverlays(c) && p.getBoolean("had_overlay", false) && (locks || alarms)) out += if (locks) "القفل" else "المنبّه"
        if (Settings.canDrawOverlays(c)) p.edit().putBoolean("had_overlay", true).apply()
        if (alarms && !Alarms.canBeExact(c)) out += "المنبّه"
        val reader = Settings.Secure.getString(c.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES).orEmpty().contains(c.packageName + "/")
        if (reader) p.edit().putBoolean("had_reader", true).apply()
        else if (p.getBoolean("had_reader", false) && SiteLog.isOn(c)) out += "تسجيل المواقع"
        val key = out.distinct().joinToString(" و"); val nm = c.getSystemService(NotificationManager::class.java)
        if (p.getString("stopped_told", "") == key) return
        p.edit().putString("stopped_told", key).apply()
        if (key.isEmpty()) nm.cancel(STOPPED_ID) else notify(c, STOPPED_ID, "$key واقف", "فيه إذن اتقفل. دوس هنا ورجّعه.", "settings")
    }

    /** The phone itself had stopped the app for hours while it was needed. */
    fun wokeUp(c: Context) {
        val p = prefs(c); val last = p.getLong("alive_at", 0L); val now = System.currentTimeMillis(); val gap = now - last
        p.edit().putLong("alive_at", now).apply()
        if (last == 0L || gap < 3 * 3_600_000L || !CommandExecutor(c).hasLocks()) return
        // A phone asleep on the table stops nothing. Used while we were gone?
        val segs = UsageTracker.timeline(c, 2).optJSONArray("segs") ?: return
        val used = (0 until segs.length()).map { segs.getJSONArray(it) }.filter { it.getLong(0) > last + 600_000L }.sumOf { it.getLong(1) - it.getLong(0) }
        if (used > 600_000L && once(c, "killed_told", UsageTracker.todayString()))
            notify(c, STOPPED_ID + 100, "الموبايل وقّف محاميحو ${spoken(gap / 1000)}", "القفل كان واقف وقتها. دوس هنا وفعّل «الشغل في الخلفية» و«التشغيل التلقائي».", "settings")
    }
    fun alive(c: Context) = prefs(c).edit().putLong("alive_at", System.currentTimeMillis()).apply()
}

/** Wakes for a task that has an hour. */
class RemindReceiver : android.content.BroadcastReceiver() { override fun onReceive(c: Context, i: Intent) { runCatching { Daily.remind(c) } } }

/** «وقفة قبل ما تفتح»: ten seconds and a question before chosen apps. */
object Pauses {
    /** Coming back this soon is the same visit. */
    private const val VISIT_MS = 3 * 60_000L
    private val ok = HashMap<String, Long>()
    private fun prefs(c: Context) = c.getSharedPreferences("controlme", Context.MODE_PRIVATE)

    fun has(c: Context, pkg: String): Boolean {
        val a = Daily.data(c).optJSONArray("pauses") ?: return false
        return (0 until a.length()).any { i -> a.getJSONObject(i).optJSONArray("keys")?.let { k -> (0 until k.length()).any { k.getString(it) == pkg } } == true }
    }
    /** [pkg] is in front now. True = put the question over it. */
    @Synchronized fun ask(c: Context, pkg: String): Boolean {
        if (!has(c, pkg)) return false
        val now = System.currentTimeMillis()
        if ((ok[pkg] ?: 0L) > now) { ok[pkg] = now + VISIT_MS; return false }
        return true
    }
    @Synchronized fun answered(c: Context, pkg: String, opened: Boolean, why: String) {
        if (opened) ok[pkg] = System.currentTimeMillis() + VISIT_MS
        val a = log(c); a.put(JSONArray().put(System.currentTimeMillis()).put(pkg).put(if (opened) 1 else 0).put(why))
        while (a.length() > 400) a.remove(0)
        prefs(c).edit().putString("pause_log", a.toString()).apply()
    }
    fun log(c: Context): JSONArray = runCatching { JSONArray(prefs(c).getString("pause_log", "[]")) }.getOrDefault(JSONArray())
    fun show(c: Context, pkg: String) {
        runCatching { c.startActivity(Intent(c, com.controlme.agent.ui.PauseActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP).putExtra("package", pkg)) }
    }
}
