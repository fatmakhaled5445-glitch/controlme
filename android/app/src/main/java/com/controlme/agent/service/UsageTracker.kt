package com.controlme.agent.service

import android.app.AppOpsManager
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Context
import android.content.Intent
import android.os.Process
import java.util.Calendar

/**
 * Per-app screen time for "today" (device local midnight → now), read
 * from the system's UsageStats events. Needs the user's "Usage access"
 * permission; without it every function returns empty/false and nothing
 * is faked.
 *
 * What is collected: package name, app label and seconds in the
 * foreground. Never content, messages, files or screen contents.
 * The number is an approximation of what the system reports (it can
 * differ by a few minutes from Digital Wellbeing).
 */
object UsageTracker {

    data class AppUsage(val pkg: String, val label: String, val seconds: Long)

    private const val MIN_SECONDS = 30L
    private const val CACHE_MS = 30_000L

    @Volatile private var cacheAt = 0L
    @Volatile private var cache: Map<String, Long> = emptyMap()
    private val lock = Any()

    fun hasAccess(context: Context): Boolean {
        val appOps = context.getSystemService(Context.APP_OPS_SERVICE) as AppOpsManager
        val mode = appOps.checkOpNoThrow(
            AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), context.packageName
        )
        return mode == AppOpsManager.MODE_ALLOWED
    }

    /** Seconds per package today. Cached for 30 s so the app blocker's
     *  frequent checks stay cheap. Empty when there is no access. */
    fun todaySeconds(context: Context, forceFresh: Boolean = false): Map<String, Long> {
        val now = System.currentTimeMillis()
        if (!forceFresh && now - cacheAt < CACHE_MS) return cache
        synchronized(lock) {
            if (!forceFresh && System.currentTimeMillis() - cacheAt < CACHE_MS) return cache
            val fresh = if (hasAccess(context)) runCatching { compute(context) }.getOrDefault(emptyMap())
                        else emptyMap()
            cache = fresh
            cacheAt = System.currentTimeMillis()
            return fresh
        }
    }

    /** Today's apps with labels, biggest first (own app and launcher
     *  excluded, tiny entries dropped). */
    fun todayApps(context: Context, forceFresh: Boolean = false): List<AppUsage> {
        val pm = context.packageManager
        return todaySeconds(context, forceFresh)
            .filter { it.value >= MIN_SECONDS }
            .map { (pkg, sec) ->
                val label = runCatching {
                    pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString()
                }.getOrDefault(pkg)
                AppUsage(pkg, label, sec)
            }
            .sortedByDescending { it.seconds }
    }

    @Suppress("DEPRECATION")
    private fun compute(context: Context): Map<String, Long> {
        val usm = context.getSystemService(Context.USAGE_STATS_SERVICE) as UsageStatsManager
        val cal = Calendar.getInstance().apply {
            set(Calendar.HOUR_OF_DAY, 0); set(Calendar.MINUTE, 0)
            set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0)
        }
        val start = cal.timeInMillis
        val end = System.currentTimeMillis()
        val events = usm.queryEvents(start, end)
        val ev = UsageEvents.Event()
        val openAt = HashMap<String, Long>()   // pkg -> time it came to foreground
        val totals = HashMap<String, Long>()   // pkg -> millis

        fun close(pkg: String, at: Long) {
            val from = openAt.remove(pkg) ?: return
            if (at > from) totals[pkg] = (totals[pkg] ?: 0L) + (at - from)
        }
        while (events.hasNextEvent()) {
            events.getNextEvent(ev)
            val pkg = ev.packageName ?: continue
            when (ev.eventType) {
                UsageEvents.Event.MOVE_TO_FOREGROUND ->
                    if (!openAt.containsKey(pkg)) openAt[pkg] = ev.timeStamp
                UsageEvents.Event.MOVE_TO_BACKGROUND -> close(pkg, ev.timeStamp)
                // 16 = SCREEN_NON_INTERACTIVE, 17 = KEYGUARD_SHOWN (API 28+):
                // the screen went off / locked, so whatever was open stopped.
                16, 17 -> openAt.keys.toList().forEach { close(it, ev.timeStamp) }
            }
        }
        // Apps still in the foreground right now count up to "now".
        openAt.keys.toList().forEach { close(it, end) }

        val home = context.packageManager.resolveActivity(
            Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME), 0
        )?.activityInfo?.packageName
        return totals
            .filterKeys { it != context.packageName && it != home }
            .mapValues { it.value / 1000L }
    }

    /** yyyy-MM-dd in the device's local time (the day the numbers belong to). */
    fun todayString(): String {
        val c = Calendar.getInstance()
        return "%04d-%02d-%02d".format(c.get(Calendar.YEAR), c.get(Calendar.MONTH) + 1, c.get(Calendar.DAY_OF_MONTH))
    }
}
