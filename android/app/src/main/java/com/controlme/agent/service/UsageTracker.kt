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
        // Some phones (Xiaomi, some Samsung) answer MODE_DEFAULT even after
        // the user turned it on; then the permission itself decides.
        // Without this the app kept asking for a permission already given.
        return mode == AppOpsManager.MODE_ALLOWED || (mode == AppOpsManager.MODE_DEFAULT &&
            context.checkCallingOrSelfPermission(android.Manifest.permission.PACKAGE_USAGE_STATS) ==
                android.content.pm.PackageManager.PERMISSION_GRANTED)
    }

    /** Today's snapshot, cached for 30 s so frequent checks stay cheap. */
    fun snapshot(context: Context, forceFresh: Boolean = false): Snapshot {
        val now = System.currentTimeMillis()
        if (!forceFresh && now - cacheAt < CACHE_MS) return cache
        synchronized(lock) {
            if (!forceFresh && System.currentTimeMillis() - cacheAt < CACHE_MS) return cache
            val (start, end) = dayBounds(0)
            val fresh = if (hasAccess(context)) runCatching { compute(context, start, end) }.getOrDefault(Snapshot())
                        else Snapshot()
            cache = fresh
            cacheAt = System.currentTimeMillis()
            return fresh
        }
    }

    // Past days never change once over: keep them for 10 minutes.
    private const val PAST_CACHE_MS = 10 * 60_000L
    private val pastCache = HashMap<Int, Pair<Long, Snapshot>>()

    /**
     * Snapshot of a whole local day: [daysAgo] = 0 is today (up to now),
     * 1 is yesterday, … Android keeps usage events for about a week, so
     * older days come back empty rather than wrong.
     */
    fun snapshotFor(context: Context, daysAgo: Int): Snapshot {
        if (daysAgo <= 0) return snapshot(context)
        synchronized(lock) {
            val hit = pastCache[daysAgo]
            if (hit != null && System.currentTimeMillis() - hit.first < PAST_CACHE_MS) return hit.second
            val (start, end) = dayBounds(daysAgo)
            val fresh = if (hasAccess(context)) runCatching { compute(context, start, end) }.getOrDefault(Snapshot())
                        else Snapshot()
            pastCache[daysAgo] = System.currentTimeMillis() to fresh
            return fresh
        }
    }

    /** Apps of any snapshot with labels, biggest first. */
    fun appsOf(context: Context, snap: Snapshot): List<AppUsage> {
        val pm = context.packageManager
        return snap.seconds
            .filter { it.value >= MIN_SECONDS }
            .map { (pkg, sec) ->
                AppUsage(pkg, labelOf(context, pkg), sec, snap.opens[pkg] ?: 0)
            }
            .sortedByDescending { it.seconds }
    }

    private val labelCache = HashMap<String, String>()
    fun labelOf(context: Context, pkg: String): String = synchronized(labelCache) {
        labelCache.getOrPut(pkg) {
            val pm = context.packageManager
            runCatching { pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString() }.getOrDefault(pkg)
        }
    }

    /** Local midnight [daysAgo] days back → the next midnight (or now for today). */
    fun dayBounds(daysAgo: Int): Pair<Long, Long> {
        val cal = Calendar.getInstance().apply {
            set(Calendar.HOUR_OF_DAY, 0); set(Calendar.MINUTE, 0)
            set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0)
            add(Calendar.DAY_OF_YEAR, -daysAgo)
        }
        val start = cal.timeInMillis
        cal.add(Calendar.DAY_OF_YEAR, 1)
        val end = if (daysAgo == 0) System.currentTimeMillis() else cal.timeInMillis
        return start to end
    }

    /** Seconds per package today (kept for the limit checks). */
    fun todaySeconds(context: Context, forceFresh: Boolean = false): Map<String, Long> =
        snapshot(context, forceFresh).seconds

    /** Today's apps with labels, biggest first (tiny entries dropped). */
    fun todayApps(context: Context, forceFresh: Boolean = false): List<AppUsage> =
        appsOf(context, snapshot(context, forceFresh))

    @Suppress("DEPRECATION")
    private fun compute(context: Context, start: Long, end: Long): Snapshot {
        val usm = context.getSystemService(Context.USAGE_STATS_SERVICE) as UsageStatsManager
        val home = context.packageManager.resolveActivity(
            Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME), 0
        )?.activityInfo?.packageName
        fun excluded(pkg: String) = pkg == context.packageName || pkg == home

        // Start reading 3 h early so an app that was already open at
        // midnight counts from midnight, not from its next switch.
        val events = usm.queryEvents(start - 3 * 3_600_000L, end)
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
        val lastCloseAt = HashMap<String, Long>() // pkg -> last time it left foreground
        fun close(pkg: String, at: Long) {
            val from = maxOf(openAt.remove(pkg) ?: return, start)
            lastCloseAt[pkg] = at
            if (at <= from || excluded(pkg)) return
            totals[pkg] = (totals[pkg] ?: 0L) + (at - from)
            addHours(from, at)
            if (at > last) last = at
            if (first == 0L || from < first) first = from
        }
        while (events.hasNextEvent()) {
            events.getNextEvent(ev)
            val inDay = ev.timeStamp >= start
            // Screen/keyguard events are counted before the package check:
            // they do not always carry a package name, and skipping them
            // would leave "screen-ons / unlocks" stuck at zero.
            when (ev.eventType) {
                15 -> { if (inDay) screenOns++; continue } // SCREEN_INTERACTIVE (API 28+)
                18 -> { if (inDay) unlocks++; continue } // KEYGUARD_HIDDEN (API 28+): phone unlocked
                // 16 = SCREEN_NON_INTERACTIVE, 17 = KEYGUARD_SHOWN: whatever
                // was open stopped.
                16, 17 -> { openAt.keys.toList().forEach { close(it, ev.timeStamp) }; continue }
            }
            val pkg = ev.packageName ?: continue
            when (ev.eventType) {
                UsageEvents.Event.MOVE_TO_FOREGROUND -> if (!openAt.containsKey(pkg)) {
                    openAt[pkg] = ev.timeStamp
                    if (inDay && !excluded(pkg)) {
                        // Moving between screens inside one app pauses and
                        // resumes it within a moment; that is the same
                        // opening, not a new one. Count a new open only
                        // when the app was really away for a bit.
                        val awayMs = ev.timeStamp - (lastCloseAt[pkg] ?: 0L)
                        if (lastCloseAt[pkg] == null || awayMs > 2_000L) {
                            opens[pkg] = (opens[pkg] ?: 0) + 1
                        }
                        if (first == 0L) first = ev.timeStamp
                    }
                }
                UsageEvents.Event.MOVE_TO_BACKGROUND -> close(pkg, ev.timeStamp)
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
     *  actually opens it, not on the periodic re-check). Kept per day
     *  for a week, so yesterday's final numbers can still be sent. */
    fun recordBlockedAttempt(context: Context, pkg: String) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val day = todayString()
        synchronized(lock) {
            val all = blockedHistory(prefs)
            val counts = all.optJSONObject(day) ?: org.json.JSONObject().also { all.put(day, it) }
            counts.put(pkg, counts.optInt(pkg, 0) + 1)
            // keep the newest 7 days
            val days = all.keys().asSequence().toList().sortedDescending()
            days.drop(7).forEach { all.remove(it) }
            prefs.edit().putString("blocked_attempts_by_day", all.toString()).apply()
        }
    }

    private fun blockedHistory(prefs: android.content.SharedPreferences): org.json.JSONObject {
        val all = runCatching { org.json.JSONObject(prefs.getString("blocked_attempts_by_day", "{}") ?: "{}") }
            .getOrDefault(org.json.JSONObject())
        // One-time move of the older single-day format.
        val legacy = runCatching { org.json.JSONObject(prefs.getString("blocked_attempts", "{}") ?: "{}") }.getOrNull()
        if (legacy != null && legacy.has("day") && !all.has(legacy.optString("day"))) {
            legacy.optJSONObject("counts")?.let { all.put(legacy.optString("day"), it) }
            prefs.edit().remove("blocked_attempts").putString("blocked_attempts_by_day", all.toString()).apply()
        }
        return all
    }

    /** Blocked attempts per package for [day] (yyyy-MM-dd). */
    fun blockedOn(context: Context, day: String): Map<String, Int> {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val counts = synchronized(lock) { blockedHistory(prefs) }.optJSONObject(day) ?: return emptyMap()
        return counts.keys().asSequence().associateWith { counts.optInt(it, 0) }
    }

    /** Today's blocked attempts per package. */
    fun blockedToday(context: Context): Map<String, Int> = blockedOn(context, todayString())

    /** yyyy-MM-dd in the device's local time (the day the numbers belong to). */
    fun todayString(): String = dayString(0)

    /** yyyy-MM-dd of the local day [daysAgo] days back. */
    fun dayString(daysAgo: Int): String {
        val c = Calendar.getInstance().apply { add(Calendar.DAY_OF_YEAR, -daysAgo) }
        return "%04d-%02d-%02d".format(c.get(Calendar.YEAR), c.get(Calendar.MONTH) + 1, c.get(Calendar.DAY_OF_MONTH))
    }
}
