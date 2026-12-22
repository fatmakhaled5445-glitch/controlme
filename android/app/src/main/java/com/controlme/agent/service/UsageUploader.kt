package com.controlme.agent.service

import android.content.Context
import com.controlme.agent.data.SupabaseClient

/**
 * Sends this device's screen time to the server. Used by [CommandService]
 * while it runs and by [KeepAliveWorker] when the system has killed it, so
 * numbers still arrive with the app closed: Android itself records app use
 * whether or not this app is alive, we only have to read and send it.
 */
object UsageUploader {
    const val INTERVAL_MS = 5 * 60_000L
    private val lock = Any()

    /** One upload round, at most every [INTERVAL_MS]. Network calls inside:
     *  never call on the main thread. */
    fun run(context: Context, client: SupabaseClient) {
        if (!client.isConfigured || !UsageTracker.hasAccess(context)) return
        synchronized(lock) {
            val prefs = context.getSharedPreferences("controlme", Context.MODE_PRIVATE)
            val now = System.currentTimeMillis()
            val since = now - prefs.getLong("usage_upload_attempt_at", 0L)
            // A negative gap means the clock moved back: do not wait it out.
            if (since in 0 until INTERVAL_MS) return
            prefs.edit().putLong("usage_upload_attempt_at", now).apply()

            val apps = UsageTracker.todayApps(context, forceFresh = true)
            val snap = UsageTracker.snapshot(context)
            val landed = runCatching {
                client.uploadUsage(UsageTracker.todayString(), apps, snap, UsageTracker.blockedToday(context), UsageTracker.resetDone(context))
            }.getOrDefault(false)
            // "Uploaded at" is stored only once the server confirmed.
            if (landed) {
                prefs.edit().putLong("usage_uploaded_at", System.currentTimeMillis()).apply()
                runCatching { uploadIcons(context, client, prefs, apps) }
            }

            // Finish the previous days: today's last upload happens minutes
            // before midnight (or not at all when the phone was off), so
            // each of the last 2 days is sent once more after it ended,
            // with its final numbers.
            val finished = prefs.getStringSet("usage_final_days", emptySet())!!.toMutableSet()
            var changed = false
            for (daysAgo in 1..2) {
                val day = UsageTracker.dayString(daysAgo)
                if (day in finished) continue
                val past = UsageTracker.snapshotFor(context, daysAgo)
                val ok = runCatching {
                    client.uploadUsage(day, UsageTracker.appsOf(context, past), past, UsageTracker.blockedOn(context, day), UsageTracker.resetDone(context))
                }.getOrDefault(false)
                if (ok) { finished.add(day); changed = true }
            }
            if (changed) {
                val keep = (0..7).map { UsageTracker.dayString(it) }.toSet()
                prefs.edit().putStringSet("usage_final_days", finished.filter { it in keep }.toSet()).apply()
            }
        }
    }

    /** Each app's real icon, once per install (cosmetic). */
    private fun uploadIcons(
        context: Context, client: SupabaseClient,
        prefs: android.content.SharedPreferences, apps: List<UsageTracker.AppUsage>
    ) {
        val sent = prefs.getStringSet("icons_uploaded", emptySet())!!.toMutableSet()
        val todo = apps.map { it.pkg }.distinct().filter { it !in sent }.take(40)
        if (todo.isEmpty()) return
        val payload = todo.mapNotNull { pkg -> AppIcons.pngFor(context, pkg)?.let { pkg to it } }
        if (payload.isNotEmpty() && client.uploadIcons(payload)) {
            payload.forEach { sent.add(it.first) }
            prefs.edit().putStringSet("icons_uploaded", sent).apply()
        }
    }
}
