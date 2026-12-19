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
        // Resilience: if the command service was killed while this
        // accessibility service stayed bound, restart polling. May be
        // refused by background FGS rules on some Android versions;
        // MainActivity.onCreate is the primary restart path.
        if (com.controlme.agent.data.DeviceTokenStore.hasToken(this)) {
            runCatching { CommandService.start(this) }
        }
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

    /** Capture the screen as JPEG bytes via the accessibility
     * screenshot API (Android 11+). Callback gets null on failure.
     * Used only during a consented screen-share session. */
    fun captureJpeg(onResult: (ByteArray?) -> Unit) {
        val prefs = getSharedPreferences("controlme", android.content.Context.MODE_PRIVATE)
        fun fail(reason: String) {
            prefs.edit().putString("screen_last_error", reason).apply()
            onResult(null)
        }
        if (android.os.Build.VERSION.SDK_INT < 30) { fail("android_too_old"); return }
        runCatching {
            takeScreenshot(
                android.view.Display.DEFAULT_DISPLAY,
                { it.run() },
                object : TakeScreenshotCallback {
                    override fun onSuccess(result: ScreenshotResult) {
                        val bmp = android.graphics.Bitmap.wrapHardwareBuffer(
                            result.hardwareBuffer, result.colorSpace
                        )?.copy(android.graphics.Bitmap.Config.ARGB_8888, false)
                        result.hardwareBuffer.close()
                        if (bmp == null) { fail("bitmap_null"); return }
                        val scaled = if (bmp.width > 720) {
                            android.graphics.Bitmap.createScaledBitmap(
                                bmp, 720, bmp.height * 720 / bmp.width, true
                            )
                        } else bmp
                        val out = java.io.ByteArrayOutputStream()
                        scaled.compress(android.graphics.Bitmap.CompressFormat.JPEG, 55, out)
                        prefs.edit()
                            .remove("screen_last_error")
                            .putLong("screen_last_frame_at", System.currentTimeMillis())
                            .apply()
                        onResult(out.toByteArray())
                    }
                    override fun onFailure(errorCode: Int) = fail("capture_failed_$errorCode")
                }
            )
        }.onFailure { fail("capture_exception") }
    }

    fun pressBack(): Boolean = performGlobalAction(GLOBAL_ACTION_BACK)

    /**
     * Remote input (REMOTE_INPUT command) during a consented session with
     * remote control. Coordinates arrive as 0..1 fractions of the screen so
     * they are resolution-independent; here they are mapped to pixels and
     * played as an accessibility gesture. Requires Android 7+ (gesture
     * dispatch) and the service staying enabled. Returns false if the
     * gesture could not be dispatched.
     */
    fun tapFraction(fx: Double, fy: Double): Boolean {
        if (android.os.Build.VERSION.SDK_INT < 24) return false
        val m = resources.displayMetrics
        val x = (fx.coerceIn(0.0, 1.0) * m.widthPixels).toFloat()
        val y = (fy.coerceIn(0.0, 1.0) * m.heightPixels).toFloat()
        val path = android.graphics.Path().apply { moveTo(x, y) }
        val stroke = android.accessibilityservice.GestureDescription.StrokeDescription(path, 0, 60)
        return runCatching {
            dispatchGesture(
                android.accessibilityservice.GestureDescription.Builder().addStroke(stroke).build(),
                null, null)
        }.getOrDefault(false)
    }

    /** Swipe / scroll: a drag from one fraction point to another. A scroll is
     * just a vertical swipe the executor builds from a wheel delta. */
    fun swipeFraction(fx1: Double, fy1: Double, fx2: Double, fy2: Double, durationMs: Long = 250): Boolean {
        if (android.os.Build.VERSION.SDK_INT < 24) return false
        val m = resources.displayMetrics
        val path = android.graphics.Path().apply {
            moveTo((fx1.coerceIn(0.0, 1.0) * m.widthPixels).toFloat(), (fy1.coerceIn(0.0, 1.0) * m.heightPixels).toFloat())
            lineTo((fx2.coerceIn(0.0, 1.0) * m.widthPixels).toFloat(), (fy2.coerceIn(0.0, 1.0) * m.heightPixels).toFloat())
        }
        val stroke = android.accessibilityservice.GestureDescription.StrokeDescription(path, 0, durationMs.coerceIn(20, 2000))
        return runCatching {
            dispatchGesture(
                android.accessibilityservice.GestureDescription.Builder().addStroke(stroke).build(),
                null, null)
        }.getOrDefault(false)
    }

    /** Type text into the currently focused editable field, if any. Android
     * has no system-wide key injection without being an IME, so this only
     * works when an input field holds accessibility focus. */
    fun typeText(text: String): Boolean {
        val node = findFocus(android.view.accessibility.AccessibilityNodeInfo.FOCUS_INPUT) ?: return false
        return runCatching {
            val args = android.os.Bundle().apply {
                putCharSequence(
                    android.view.accessibility.AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,
                    text)
            }
            node.performAction(android.view.accessibility.AccessibilityNodeInfo.ACTION_SET_TEXT, args)
        }.getOrDefault(false).also { runCatching { node.recycle() } }
    }

    /** Owner switches Accessibility off from inside the app (e.g. to use
     * InstaPay). Blocking continues through [LightBlocker]. */
    fun turnOff() = disableSelf()

    override fun onAccessibilityEvent(event: AccessibilityEvent) {
        if (event.eventType != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) return
        val pkg = event.packageName?.toString() ?: return
        // Record every foreground change, including our own block
        // screen, so the periodic re-check does not relaunch it
        // while it is already showing.
        val previousPkg = lastForegroundPkg
        lastForegroundPkg = pkg
        if (pkg == packageName) return // ignore our own screens
        if (executor.isBlocked(pkg)) {
            // Count only a real open: the foreground actually changed to
            // this app. One open can fire several window events (splash,
            // then main screen); counting each would inflate "attempts".
            // The 5 s re-check never reaches here, so it never counts.
            if (previousPkg != pkg) {
                runCatching { UsageTracker.recordBlockedAttempt(this, pkg) }
            }
            showBlockScreen(pkg)
        }
    }

    private fun showBlockScreen(pkg: String) {
        val intent = Intent(this, BlockedActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            putExtra(BlockedActivity.EXTRA_PACKAGE, pkg)
            putExtra(BlockedActivity.EXTRA_REASON, if (executor.isLimitReached(pkg)) "limit" else "rule")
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
