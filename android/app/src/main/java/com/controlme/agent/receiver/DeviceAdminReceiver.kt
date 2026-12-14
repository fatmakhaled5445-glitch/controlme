package com.controlme.agent.receiver

import android.app.admin.DeviceAdminReceiver
import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.widget.Toast

/**
 * Device Admin receiver — the provisioning level that makes LOCK_DEVICE
 * real on Android: [DevicePolicyManager.lockNow] locks the screen
 * immediately, exactly like pressing the power button. It cannot unlock
 * the device (no API can, on a secured device); the user unlocks with
 * their own PIN/biometrics, which is why UNLOCK_DEVICE stays
 * NOT_SUPPORTED.
 *
 * Device Admin is strictly opt-in: the device owner enables ControlMe in
 * Settings > Security > Device admin apps (the agent's home screen
 * deep-links there), and can revoke it in the same place at any time.
 * Without it, LOCK_DEVICE fails honestly with ENFORCEMENT_UNAVAILABLE.
 *
 * Ported from the Claude ControlMe version (2026-12-14 merge), with its
 * missing ComponentName import fixed.
 */
class DeviceAdminReceiver : DeviceAdminReceiver() {

    override fun onEnabled(context: Context, intent: Intent) {
        Toast.makeText(context, "ControlMe Device Admin enabled", Toast.LENGTH_SHORT).show()
    }

    override fun onDisabled(context: Context, intent: Intent) {
        Toast.makeText(context, "ControlMe Device Admin disabled", Toast.LENGTH_SHORT).show()
    }

    override fun onDisableRequested(context: Context, intent: Intent): CharSequence =
        "Disabling ControlMe Device Admin stops remote device locking (LOCK_DEVICE)."

    companion object {
        fun component(context: Context): ComponentName =
            ComponentName(context, DeviceAdminReceiver::class.java)

        fun isActive(context: Context): Boolean {
            val dpm = context.getSystemService(DevicePolicyManager::class.java)
                ?: return false
            return dpm.isAdminActive(component(context))
        }

        /** Locks the screen now. Returns false when Device Admin is off. */
        fun lockNow(context: Context): Boolean {
            val dpm = context.getSystemService(DevicePolicyManager::class.java)
                ?: return false
            if (!dpm.isAdminActive(component(context))) return false
            dpm.lockNow()
            return true
        }
    }
}
