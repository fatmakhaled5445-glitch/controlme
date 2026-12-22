package com.controlme.agent.service

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import com.controlme.agent.MainActivity
import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar

/**
 * The alarms that ring on this phone. The list is written by the app's own
 * screens at once, and by the server sync (an alarm set on the laptop).
 * Only the nearest one is registered with Android; it registers the next.
 */
object Alarms {
    private const val LATE_MS = 15 * 60_000L

    private fun prefs(c: Context) = c.getSharedPreferences("alarms", Context.MODE_PRIVATE)

    fun list(c: Context): List<JSONObject> = runCatching {
        val a = JSONArray(prefs(c).getString("list", "[]")); (0 until a.length()).map { a.getJSONObject(it) }
    }.getOrDefault(emptyList())

    /** From the screens. [pending] = not on the server yet, so the server's
     *  older copy must not replace it. */
    fun fromApp(c: Context, list: JSONArray, pending: Boolean) {
        prefs(c).edit().putString("list", list.toString()).putBoolean("pending", pending).apply()
        schedule(c)
    }

    fun fromServer(c: Context, list: JSONArray) {
        val p = prefs(c)
        if (p.getBoolean("pending", false) || p.getString("list", "") == list.toString()) return
        p.edit().putString("list", list.toString()).apply()
        schedule(c)
    }

    /** One-time alarms that already rang; the screens switch them off. */
    fun fired(c: Context): Set<String> = prefs(c).getStringSet("fired", emptySet())!!.toSet()
    fun forgetFired(c: Context, ids: Set<String>) {
        prefs(c).edit().putStringSet("fired", fired(c) - ids).apply(); schedule(c)
    }

    private fun days(a: JSONObject): Set<Int> {
        val d = a.optJSONArray("days") ?: return emptySet()
        return (0 until d.length()).map { d.getInt(it) }.toSet()
    }

    /** Next time after [from] this alarm rings, or null. Days: Mon=1..Sun=7. */
    fun next(a: JSONObject, from: Long): Long? {
        val days = days(a)
        for (i in 0..7) {
            val c = Calendar.getInstance().apply {
                timeInMillis = from; add(Calendar.DAY_OF_YEAR, i)
                set(Calendar.HOUR_OF_DAY, a.getInt("hour")); set(Calendar.MINUTE, a.getInt("minute"))
                set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0)
            }
            val iso = (c.get(Calendar.DAY_OF_WEEK) + 5) % 7 + 1
            if (c.timeInMillis > from && (days.isEmpty() || iso in days)) return c.timeInMillis
        }
        return null
    }

    private fun pending(c: Context) = PendingIntent.getBroadcast(
        c, 77, Intent(c, AlarmReceiver::class.java).setAction(AlarmReceiver.RING),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    )

    fun schedule(c: Context, from: Long = System.currentTimeMillis()) {
        val p = prefs(c); val done = fired(c)
        var at = Long.MAX_VALUE; var alarm: JSONObject? = null; var left = -1
        for (a in list(c)) {
            if (!a.optBoolean("enabled") || !a.optBoolean("on_phone", true) || a.optString("id") in done) continue
            val t = runCatching { next(a, from) }.getOrNull() ?: continue
            if (t < at) { at = t; alarm = a; left = a.optInt("snooze", 1) }
        }
        val sn = p.getLong("snooze_at", 0L)
        if (sn > from && sn < at) {
            runCatching { JSONObject(p.getString("snooze_alarm", "")!!) }.getOrNull()?.let { at = sn; alarm = it; left = p.getInt("snooze_left", 0) }
        }
        val am = c.getSystemService(AlarmManager::class.java)
        val pi = pending(c)
        val a = alarm
        if (a == null) { am.cancel(pi); p.edit().remove("next").putLong("next_at", 0L).apply(); return }
        p.edit().putLong("next_at", at).putInt("next_left", left).putString("next", a.toString()).apply()
        val show = PendingIntent.getActivity(c, 78, Intent(c, MainActivity::class.java).putExtra("open", "alarm"),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        // The same kind of alarm the phone's own clock uses: rings on time
        // even in battery saving, and shows the clock sign at the top.
        runCatching { am.setAlarmClock(AlarmManager.AlarmClockInfo(at, show), pi) }
            .onFailure { am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi) }
    }

    /** Ring whatever is due now (or was due while the phone was off). */
    fun ringDue(c: Context) {
        val p = prefs(c); val at = p.getLong("next_at", 0L); val now = System.currentTimeMillis()
        val a = p.getString("next", null)?.let { runCatching { JSONObject(it) }.getOrNull() }
        if (a != null && at in (now - LATE_MS)..(now + 2_000L)) {
            p.edit().remove("snooze_at").putLong("next_at", 0L).apply()
            ring(c, a, p.getInt("next_left", 0), false)
        }
        schedule(c, now + 2_000L)
    }

    fun ring(c: Context, alarm: JSONObject, snoozes: Int, test: Boolean) {
        c.startForegroundService(Intent(c, AlarmService::class.java)
            .putExtra("alarm", alarm.toString()).putExtra("snoozes", snoozes).putExtra("test", test))
    }

    fun stopped(c: Context, a: JSONObject) {
        if (days(a).isEmpty()) prefs(c).edit().putStringSet("fired", fired(c) + a.optString("id")).apply()
        prefs(c).edit().remove("snooze_at").apply()
        schedule(c)
    }

    fun snooze(c: Context, a: JSONObject, left: Int) {
        prefs(c).edit().putLong("snooze_at", System.currentTimeMillis() + 5 * 60_000L)
            .putString("snooze_alarm", a.toString()).putInt("snooze_left", left).apply()
        schedule(c)
    }

    fun canBeExact(c: Context): Boolean =
        Build.VERSION.SDK_INT < 31 || c.getSystemService(AlarmManager::class.java).canScheduleExactAlarms()
}

/** Rings when due; registers again after a restart, an update or a clock change. */
class AlarmReceiver : BroadcastReceiver() {
    companion object { const val RING = "com.controlme.agent.RING" }
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            RING, Intent.ACTION_BOOT_COMPLETED -> runCatching { Alarms.ringDue(context) }.onFailure { Alarms.schedule(context) }
            else -> Alarms.schedule(context)
        }
    }
}
