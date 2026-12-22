package com.controlme.agent.service

import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Context
import android.content.Intent
import android.provider.Settings
import com.controlme.agent.ui.BlockedActivity

/**
 * App blocking WITHOUT the Accessibility service ("الوضع العادي").
 *
 * Some apps — InstaPay, banking and wallet apps — refuse to run while any
 * third-party accessibility service is on (an anti-fraud check we must not
 * and cannot bypass). So blocking also works without it:
 *
 *  - the foreground app is read from Usage Access (already granted for the
 *    screen-time numbers), checked about once a second;
 *  - the block screen is opened with "Display over other apps" permission,
 *    which Android requires before a background app may open a screen.
 *
 * Only runs while the Accessibility-based [AppBlocker] is off, so the two
 * never fight. Reacts within ~1 s instead of instantly — that is the only
 * difference the device owner sees.
 */
object LightBlocker {
    private var foreground: String? = null
    private var lastQueryAt = 0L
    private var lastShownAt = 0L
    private var lastShownPkg: String? = null

    fun canRun(context: Context): Boolean =
        AppBlocker.instance == null && Settings.canDrawOverlays(context) && UsageTracker.hasAccess(context)

    /** One check. Called by [CommandService] every second. */
    fun tick(context: Context, executor: CommandExecutor) {
        if (!canRun(context)) { foreground = null; lastQueryAt = 0L; return }
        val usm = context.getSystemService(UsageStatsManager::class.java) ?: return
        val now = System.currentTimeMillis()
        val from = if (lastQueryAt == 0L) now - 60_000L else lastQueryAt - 1_000L
        lastQueryAt = now
        val previous = foreground
        runCatching {
            val events = usm.queryEvents(from, now)
            val ev = UsageEvents.Event()
            while (events.hasNextEvent()) {
                events.getNextEvent(ev)
                if (ev.eventType == UsageEvents.Event.ACTIVITY_RESUMED) foreground = ev.packageName
            }
        }
        val pkg = foreground ?: return
        if (pkg == context.packageName) return
        if (!executor.isBlocked(pkg)) {
            if (!executor.isProtected(pkg) && Pauses.ask(context, pkg) && (previous != pkg || now - lastShownAt > 4_000L)) { lastShownAt = now; Pauses.show(context, pkg) }
            return
        }
        // Count a real open only (the foreground changed to this app).
        if (previous != pkg) runCatching { UsageTracker.recordBlockedAttempt(context, pkg) }
        // Don't stack the block screen: after showing it, wait for the
        // foreground to change (our own screen resumes) or 4 s.
        if (pkg == lastShownPkg && now - lastShownAt < 4_000L && previous == pkg) return
        lastShownPkg = pkg; lastShownAt = now
        runCatching {
            context.startActivity(Intent(context, BlockedActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                putExtra(BlockedActivity.EXTRA_PACKAGE, pkg)
                putExtra(BlockedActivity.EXTRA_REASON, if (executor.isLimitReached(pkg)) "limit" else "rule")
            })
        }
    }
}
