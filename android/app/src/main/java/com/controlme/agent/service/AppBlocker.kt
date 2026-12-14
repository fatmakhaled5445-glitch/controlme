package com.controlme.agent.service

import android.accessibilityservice.AccessibilityService
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.view.accessibility.AccessibilityEvent
import com.controlme.agent.ui.BlockedActivity

/**
 * Best-effort app blocker (no Device Owner).
 *
 * Watches window-state changes via the Accessibility API. When a package on
 * the block-list comes to the foreground, [BlockedActivity] is shown on top.
 * This is NOT a silent kill: the user sees the block screen and can leave the
 * app. It requires the user to enable the service in
 * Settings > Accessibility > ControlMe, and Usage Access for usage stats.
 *
 * Window events alone miss a block that starts while the app is already
 * in the foreground (a scheduled rule's window opening, or a TEMP_LOCK /
 * LOCK_APP command landing): no window change fires, so nothing would
 * enforce until the user leaves and returns. A 5 s re-check of the last
 * foreground package closes that gap, mirroring the Windows agent's
 * 2 s watcher. It reads no window content
 * (canRetrieveWindowContent stays false) — only the package name the
 * window-state events already deliver.
 *
 * With Device Owner, this service is unnecessary: DevicePolicyManager can
 * hide the app entirely. That path is intentionally not implemented here
 * until official provisioning exists.
 */
class AppBlocker : AccessibilityService() {

    private lateinit var executor: CommandExecutor
    private var lastForegroundPkg: String? = null
    private val handler = Handler(Looper.getMainLooper())
    private val recheck = object : Runnable {
        override fun run() {
            val pkg = lastForegroundPkg
            if (pkg != null && pkg != packageName && executor.isBlocked(pkg)) {
                showBlockScreen(pkg)
            }
            handler.postDelayed(this, RECHECK_INTERVAL_MS)
        }
    }

    override fun onServiceConnected() {
        super.onServiceConnected()
        executor = CommandExecutor(this)
        instance = this
        handler.postDelayed(recheck, RECHECK_INTERVAL_MS)
    }

    /**
     * Remote navigation (PRESS_HOME / PRESS_BACK commands, ported from
     * the Claude ControlMe version in the 2026-12-14 merge). These run
     * only while the device owner keeps this service enabled in
     * Settings > Accessibility; [performGlobalAction] reports whether
     * the action actually happened, and the executor acks success only
     * on true.
     */
    fun pressHome(): Boolean = performGlobalAction(GLOBAL_ACTION_HOME)

    fun pressBack(): Boolean = performGlobalAction(GLOBAL_ACTION_BACK)

    override fun onAccessibilityEvent(event: AccessibilityEvent) {
        if (event.eventType != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) return
        val pkg = event.packageName?.toString() ?: return
        // Record every foreground change, including our own block
        // screen, so the periodic re-check does not relaunch it
        // while it is already showing.
        lastForegroundPkg = pkg
        if (pkg == packageName) return // ignore our own screens
        if (executor.isBlocked(pkg)) showBlockScreen(pkg)
    }

    private fun showBlockScreen(pkg: String) {
        val intent = Intent(this, BlockedActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            putExtra(BlockedActivity.EXTRA_PACKAGE, pkg)
        }
        startActivity(intent)
    }

    override fun onInterrupt() = Unit

    override fun onDestroy() {
        handler.removeCallbacks(recheck)
        if (instance === this) instance = null
        super.onDestroy()
    }

    companion object {
        private const val RECHECK_INTERVAL_MS = 5_000L

        /** The connected service, or null while Accessibility is off. */
        @Volatile
        var instance: AppBlocker? = null
            private set
    }
}
