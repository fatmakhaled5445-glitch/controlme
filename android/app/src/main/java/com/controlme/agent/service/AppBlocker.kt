package com.controlme.agent.service

import android.accessibilityservice.AccessibilityService
import android.content.Intent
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
 * With Device Owner, this service is unnecessary: DevicePolicyManager can
 * hide the app entirely. That path is intentionally not implemented here
 * until official provisioning exists.
 */
class AppBlocker : AccessibilityService() {

    private lateinit var executor: CommandExecutor

    override fun onServiceConnected() {
        super.onServiceConnected()
        executor = CommandExecutor(this)
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent) {
        if (event.eventType != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) return
        val pkg = event.packageName?.toString() ?: return
        if (pkg == packageName) return // ignore our own screens
        if (executor.isBlocked(pkg)) {
            val intent = Intent(this, BlockedActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                putExtra(BlockedActivity.EXTRA_PACKAGE, pkg)
            }
            startActivity(intent)
        }
    }

    override fun onInterrupt() = Unit
}
