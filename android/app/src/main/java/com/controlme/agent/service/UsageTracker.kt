package com.controlme.agent.service

import android.app.AppOpsManager
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Context
import android.content.Intent
import android.os.Process
import java.util.Calendar

/**
 * Screen-time details for "today" (device local midnight → now), read from
 * the system's UsageStats events. Needs the user's "Usage access"
 * permission; without it everything returns empty and nothing is faked.
 *
 * Collected (numbers only): seconds per app, seconds per hour of the day,
 * times each app was opened, times the screen turned on / the phone was
 * unlocked, first and last use time, and blocked-app attempts counted by
 * this app itself. Never content, messages, files or screen contents.
 * Values approximate what the system reports (can differ by minutes from
 * Digital Wellbeing).
 */
object UsageTracker {

    data class AppUsage(val pkg: String, val label: String, val seconds: Long, val opens: Int = 0)

    /** Everything computed in one pass over today's events. */
    data class Snapshot(
        val seconds: Map<String, Long> = emptyMap(),   // pkg -> seconds
        val opens: Map<String, Int> = emptyMap(),      // pkg -> times opened
        val hourly: List<Int> = List(24) { 0 },        // seconds of use per hour
        val unlocks: Int = 0,
        val screenOns: Int = 0,
        val firstUseMs: Long = 0L,
        val lastUseMs: Long = 0L
    )

    private const val MIN_SECONDS = 30L
    private const val CACHE_MS = 30_000L

    @Volatile private var cacheAt = 0L
    @Volatile private var cache: Snapshot = Snapshot()
    private val lock = Any()

    fun hasAccess(context: Context): Boolean {
        val appOps = context.getSystemService(Context.APP_OPS_SERVICE) as AppOpsManager
        val mode = appOps.checkOpNoThrow(
            AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), context.packageName
        )
        return mode == AppOpsManager.MODE_ALLOWED
    }

    /** Today's snapshot, cached for 30 s so frequent checks stay cheap. */
    fun snapshot(context: Context, forceFresh: Boolean = false): Snapshot {
        val now = System.currentTimeMillis()
        if (!forceFresh && now - cacheAt < CACHE_MS) return cache
        synchronized(lock) {
            if (!forceFresh && System.currentTimeMillis() - cacheAt < CACHE_MS) return cache
            val fresh = if (hasAccess(context)) runCatching { compute(context) }.getOrDefault(Snapshot())
                        else Snapshot()
            cache = fresh
            cacheAt = System.currentTimeMillis()
            return fresh
        }
    }

    /** Seconds per package today (kept for the limit checks). */
    fun todaySeconds(context: Context, forceFresh: Boolean = false): Map<String, Long> =
        snapshot(context, forceFresh).seconds

    /** Today's apps with labels, biggest first (tiny entries dropped). */
    fun todayApps(context: Context, forceFresh: Boolean = false): List<AppUsage> {
        val pm = context.packageManager
        val snap = snapshot(context, forceFresh)
        return snap.seconds
            .filter { it.value >= MIN_SECONDS }
            .map { (pkg, sec) ->
                val label = runCatching {
                    pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString()
                }.getOrDefault(pkg)
                AppUsage(pkg, label, sec, snap.opens[pkg] ?: 0)
            }
            .sortedByDescending { it.seconds }
    }

    @Suppress("DEPRECATION")
    private fun compute(context: Context): Snapshot {
        val usm = context.getSystemService(Context.USAGE_STATS_SERVICE) as UsageStatsManager
        val cal = Calendar.getInstance().apply {
            set(Calendar.HOUR_OF_DAY, 0); set(Calendar.MINUTE, 0)
            set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0)
        }
        val start = cal.timeInMillis
        val end = System.currentTimeMillis()
        val home = context.packageManager.resolveActivity(
            Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME), 0
        )?.activityInfo?.packageName
        fun excluded(pkg: String) = pkg == context.packageName || pkg == home

        val events = usm.queryEvents(start, end)
        val ev = UsageEvents.Event()
        val openAt = HashMap<String, Long>()   // pkg -> time it came to foreground
        val totals = HashMap<String, Long>()   // pkg -> millis
        val opens = HashMap<String, Int>()
        val hourlyMs = LongArray(24)
        var unlocks = 0
        var screenOns = 0
        var first = 0L
        var last = 0L

        fun addHours(from: Long, to: Long) {
            for (h in 0 until 24) {
                val hs = start + h * 3_600_000L
                val overlap = minOf(to, hs + 3_600_000L) - maxOf(from, hs)
                if (overlap > 0) hourlyMs[h] += overlap
            }
        }
        fun close(pkg: String, at: Long) {
            val from = openAt.remove(pkg) ?: return
            if (at <= from || excluded(pkg)) return
            totals[pkg] = (totals[pkg] ?: 0L) + (at - from)
            addHours(from, at)
            if (at > last) last = at
        }
        while (events.hasNextEvent()) {
            events.getNextEvent(ev)
            val pkg = ev.packageName ?: continue
            when (ev.eventType) {
                UsageEvents.Event.MOVE_TO_FOREGROUND -> if (!openAt.containsKey(pkg)) {
                    openAt[pkg] = ev.timeStamp
                    if (!excluded(pkg)) {
                        opens[pkg] = (opens[pkg] ?: 0) + 1
                        if (first == 0L) first = ev.timeStamp
                    }
                }
                UsageEvents.Event.MOVE_TO_BACKGROUND -> close(pkg, ev.timeStamp)
                15 -> screenOns++ // SCREEN_INTERACTIVE (API 28+)
                // 16 = SCREEN_NON_INTERACTIVE, 17 = KEYGUARD_SHOWN: whatever
                // was open stopped.
                16, 17 -> openAt.keys.toList().forEach { close(it, ev.timeStamp) }
                18 -> unlocks++ // KEYGUARD_HIDDEN (API 28+): phone unlocked
            }
        }
        // Apps still in the foreground right now count up to "now".
        openAt.keys.toList().forEach { close(it, end) }

        return Snapshot(
            seconds = totals.mapValues { it.value / 1000L },
            opens = opens,
            hourly = hourlyMs.map { (it / 1000L).toInt().coerceIn(0, 3600) },
            unlocks = unlocks,
            screenOns = screenOns,
            firstUseMs = first,
            lastUseMs = last
        )
    }

    // ---- blocked-app attempts (counted by AppBlocker, shown honestly) ----
    private const val PREFS = "controlme"

    /** Count one attempt to open a blocked app (called when the user
     *  actually opens it, not on the periodic re-check). */
    fun recordBlockedAttempt(context: Context, pkg: String) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val day = todayString()
        synchronized(lock) {
            val obj = runCatching { org.json.JSONObject(prefs.getString("blocked_attempts", "{}") ?: "{}") }
                .getOrDefault(org.json.JSONObject())
            if (obj.optString("day") != day) { obj.put("day", day); obj.put("counts", org.json.JSONObject()) }
            val counts = obj.optJSONObject("counts") ?: org.json.JSONObject().also { obj.put("counts", it) }
            counts.put(pkg, counts.optInt(pkg, 0) + 1)
            prefs.edit().putString("blocked_attempts", obj.toString()).apply()
        }
    }

    /** Today's blocked attempts per package (empty if the stored day is old). */
    fun blockedToday(context: Context): Map<String, Int> {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val obj = runCatching { org.json.JSONObject(prefs.getString("blocked_attempts", "{}") ?: "{}") }
            .getOrNull() ?: return emptyMap()
        if (obj.optString("day") != todayString()) return emptyMap()
        val counts = obj.optJSONObject("counts") ?: return emptyMap()
        return counts.keys().asSequence().associateWith { counts.optInt(it, 0) }
    }

    /** yyyy-MM-dd in the device's local time (the day the numbers belong to). */
    fun todayString(): String {
        val c = Calendar.getInstance()
        return "%04d-%02d-%02d".format(c.get(Calendar.YEAR), c.get(Calendar.MONTH) + 1, c.get(Calendar.DAY_OF_MONTH))
    }
}
