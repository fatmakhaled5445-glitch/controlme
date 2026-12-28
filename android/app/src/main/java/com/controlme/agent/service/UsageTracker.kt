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

    private const val MIN_SECONDS = 10L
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
                android.content.pm.PackageManager.PERMISSION_GRANTED) || canReallyRead(context)
    }

    // The permission flag can be wrong on some phones (Xiaomi above all).
    // The honest test is whether the system hands over other apps' events:
    // without the permission it returns none.
    @Volatile private var probeAt = 0L
    @Volatile private var probeOk = false
    private fun canReallyRead(context: Context): Boolean {
        val now = System.currentTimeMillis()
        if (now - probeAt < 30_000L) return probeOk
        probeAt = now
        probeOk = runCatching {
            val usm = context.getSystemService(Context.USAGE_STATS_SERVICE) as UsageStatsManager
            val events = usm.queryEvents(now - 6 * 3_600_000L, now)
            val ev = UsageEvents.Event()
            var found = false
            while (!found && events.hasNextEvent()) {
                events.getNextEvent(ev)
                val pkg = ev.packageName
                found = ev.eventType == UsageEvents.Event.MOVE_TO_FOREGROUND &&
                    pkg != null && pkg != context.packageName
            }
            found
        }.getOrDefault(false)
        return probeOk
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

    // This app is an app like any other, but not its ringing alarm, its
    // "locked" card or its pause: those open by themselves.
    private const val OWN_CARDS = "(own cards)"
    private fun who(context: Context, ev: UsageEvents.Event): String {
        val pkg = ev.packageName ?: ""
        return if (pkg == context.packageName && ev.className?.endsWith(".MainActivity") == false) OWN_CARDS else pkg
    }

    /** Launchers and system surfaces: being on them is not using an app. */
    private fun systemSurfaces(context: Context): Set<String> {
        val homes = runCatching {
            context.packageManager.queryIntentActivities(
                Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME), 0
            ).mapNotNull { it.activityInfo?.packageName }
        }.getOrDefault(emptyList())
        // Settings also answers the HOME intent (its fallback screen), but
        // time spent in Settings is real use.
        return (homes - "com.android.settings").toSet() +
            setOf("android", "com.android.systemui", OWN_CARDS)
    }

    /** Apps that can ring: the phone's clock, Alarmy and the like. */
    private fun alarmApps(context: Context): Set<String> = runCatching {
        context.packageManager.queryIntentActivities(Intent(android.provider.AlarmClock.ACTION_SET_ALARM), 0)
            .mapNotNull { it.activityInfo?.packageName }.toSet()
    }.getOrDefault(emptySet()) + "droom.sleepIfUCan"

    private const val PREF_SINCE = "usage_since"
    private const val PREF_RESET = "usage_reset"

    /** The server's last "start from zero" that this phone has carried out. */
    fun resetDone(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getLong(PREF_RESET, 0L)

    /** Count from [since] on; what came before belongs to someone else or was
     *  set back to zero. [reset] is the server's number for it, 0 if ours. */
    fun startFrom(context: Context, since: Long, reset: Long = 0L) = synchronized(lock) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putLong(PREF_SINCE, since).putLong(PREF_RESET, reset)
            .remove("blocked_attempts_by_day").remove("alarm_stops").remove("pause_log").remove("blocked_attempts").remove("usage_final_days").remove("usage_upload_attempt_at").apply()
        cacheAt = 0L; cache = Snapshot(); pastCache.clear()
        SiteLog.clear(context)
    }

    private fun compute(context: Context, midnight: Long, end: Long): Snapshot {
        val start = maxOf(midnight, context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getLong(PREF_SINCE, 0L))
        if (start >= end) return Snapshot()
        val usm = context.getSystemService(Context.USAGE_STATS_SERVICE) as UsageStatsManager
        val skip = systemSurfaces(context)
        // Start reading 3 h early so an app that was already open at
        // midnight counts from midnight, not from its next switch.
        val events = usm.queryEvents(start - 3 * 3_600_000L, end)
        val stream = sequence {
            val ev = UsageEvents.Event()
            while (events.hasNextEvent()) {
                events.getNextEvent(ev)
                yield(UsageMath.Ev(ev.timeStamp, ev.eventType, who(context, ev), ev.className ?: ""))
            }
        }
        val r = UsageMath.compute(stream, start, end, { it in skip }, midnight, alarmApps(context)::contains)
        return Snapshot(
            seconds = r.seconds, opens = r.opens, hourly = r.hourly,
            unlocks = r.unlocks, screenOns = r.screenOns,
            firstUseMs = r.firstUseMs, lastUseMs = r.lastUseMs
        )
    }

    /** Every stretch of use and every unlock of the last days, for «عاداتك». */
    fun timeline(context: Context, days: Int): org.json.JSONObject {
        val now = System.currentTimeMillis()
        val out = org.json.JSONObject().put("now", now)
        if (!hasAccess(context)) return out
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val start = maxOf(dayBounds(days).first, prefs.getLong(PREF_SINCE, 0L)); val skip = systemSurfaces(context)
        val usm = context.getSystemService(Context.USAGE_STATS_SERVICE) as UsageStatsManager
        val events = usm.queryEvents(start, now); val ev = UsageEvents.Event(); val list = ArrayList<UsageMath.Ev>()
        while (events.hasNextEvent()) { events.getNextEvent(ev); list.add(UsageMath.Ev(ev.timeStamp, ev.eventType, who(context, ev), ev.className ?: "")) }
        val segs = org.json.JSONArray(); val labels = org.json.JSONObject()
        fun name(p: String) { if (p.isNotEmpty() && !labels.has(p)) labels.put(p, labelOf(context, p)) }
        UsageMath.compute(list.asSequence(), start, now, { it in skip }, rings = alarmApps(context)::contains) { p, a, b -> if (b - a >= 1_000L) { segs.put(org.json.JSONArray().put(a).put(b).put(p)); name(p) } }
        val looks = org.json.JSONArray()
        UsageMath.looks(list.asSequence(), now) { it in skip || it == context.packageName }.forEach { looks.put(org.json.JSONArray().put(it.from).put(it.to).put(it.first)); name(it.first) }
        val stops = org.json.JSONArray(prefs.getString("alarm_stops", "[]") ?: "[]")
        return out.put("segs", segs).put("sessions", looks).put("labels", labels).put("stops", stops).put("pauses", Pauses.log(context))
    }

    /** Someone switched the alarm off (it did not just give up). */
    fun alarmStopped(context: Context) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val old = runCatching { org.json.JSONArray(prefs.getString("alarm_stops", "[]")) }.getOrDefault(org.json.JSONArray())
        val all = (0 until old.length()).map { old.getLong(it) } + System.currentTimeMillis()
        prefs.edit().putString("alarm_stops", org.json.JSONArray(all.takeLast(20)).toString()).apply()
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
