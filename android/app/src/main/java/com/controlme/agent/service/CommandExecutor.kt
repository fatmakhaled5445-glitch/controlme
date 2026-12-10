package com.controlme.agent.service

import android.app.usage.UsageStatsManager
import android.content.Context
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.os.Build
import com.controlme.agent.data.AppInfo
import com.controlme.agent.data.Command
import com.controlme.agent.data.CommandType
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

/**
 * Executes one remote command on this device and returns a JSON result string.
 *
 * Honest limits (see README):
 * - Without Device Owner, LOCK/BLOCK is best-effort: the package is added to
 *   the local block-list and [AppBlocker] shows [BlockedActivity] when the app
 *   comes to the foreground. It cannot silently kill another app's process.
 * - With Device Owner (official provisioning only), the same commands would
 *   call DevicePolicyManager.setApplicationHidden() — that path is NOT wired
 *   here until provisioning is implemented; claiming otherwise would be false.
 * - START_SCREEN_SHARE only proceeds if the device owner tapped "Allow" in
 *   the in-app consent dialog (stored in prefs). No silent screen capture.
 */
class CommandExecutor(private val context: Context) {

    private val prefs = context.getSharedPreferences("controlme", Context.MODE_PRIVATE)
    private val json = Json { ignoreUnknownKeys = true }

    fun execute(cmd: Command): String {
        val payload = cmd.payload
        return when (cmd.type) {
            CommandType.PING.name -> """{"device":"${Build.MODEL}","sdk":${Build.VERSION.SDK_INT}}"""
            CommandType.GET_INSTALLED_APPS.name -> json.encodeToString(installedApps())
            CommandType.GET_USAGE.name -> json.encodeToString(usageLast24h())
            CommandType.LOCK_APP.name, CommandType.BLOCK_APP.name -> {
                val pkg = (payload["package_name"] ?: payload["package"] ?: payload["app_id"]) ?: error("missing payload.package_name")
                setBlocked(pkg, true)
                """{"package":"$pkg","blocked":true}"""
            }
            CommandType.UNLOCK_APP.name, CommandType.ALLOW_APP.name -> {
                val pkg = (payload["package_name"] ?: payload["package"] ?: payload["app_id"]) ?: error("missing payload.package_name")
                setBlocked(pkg, false)
                """{"package":"$pkg","blocked":false}"""
            }
            CommandType.START_SCREEN_SHARE.name -> {
                check(prefs.getBoolean("screen_share_consent", false)) {
                    "Screen share denied: device owner has not granted consent in the app."
                }
                // TODO: start MediaProjection flow (requires a user-facing
                // MediaProjection permission prompt at session start).
                """{"screen_share":"consented_pending_projection_prompt"}"""
            }
            else -> error("unknown command type: ${cmd.type}")
        }
    }

    fun isBlocked(packageName: String): Boolean =
        prefs.getStringSet("blocked_packages", emptySet())?.contains(packageName) == true

    private fun setBlocked(packageName: String, blocked: Boolean) {
        val set = prefs.getStringSet("blocked_packages", emptySet())!!.toMutableSet()
        if (blocked) set.add(packageName) else set.remove(packageName)
        prefs.edit().putStringSet("blocked_packages", set).apply()
    }

    fun installedApps(): List<AppInfo> {
        val pm = context.packageManager
        return pm.getInstalledApplications(PackageManager.GET_META_DATA)
            .filter { it.flags and ApplicationInfo.FLAG_SYSTEM == 0 }
            .map {
                AppInfo(
                    packageName = it.packageName,
                    label = pm.getApplicationLabel(it).toString(),
                    isBlocked = isBlocked(it.packageName)
                )
            }.sortedBy { it.label.lowercase() }
    }

    private fun usageLast24h(): List<Map<String, Any>> {
        val usm = context.getSystemService(Context.USAGE_STATS_SERVICE) as UsageStatsManager
        val end = System.currentTimeMillis()
        val stats = usm.queryUsageStats(
            UsageStatsManager.INTERVAL_DAILY, end - 86_400_000L, end
        ) ?: return emptyList()
        return stats.filter { it.totalTimeInForeground > 0 }
            .map {
                mapOf(
                    "package" to it.packageName,
                    "foreground_ms" to it.totalTimeInForeground,
                    "last_used_ms" to it.lastTimeUsed
                )
            }
    }
}
