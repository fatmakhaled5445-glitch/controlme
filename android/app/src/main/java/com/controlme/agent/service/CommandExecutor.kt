package com.controlme.agent.service

import android.app.usage.UsageStatsManager
import android.content.Context
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.os.Build
import com.controlme.agent.data.AppInfo
import com.controlme.agent.data.AppRule
import com.controlme.agent.data.Command
import com.controlme.agent.data.CommandType
import com.controlme.agent.data.UsageLimit
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.doubleOrNull
import java.time.Instant

/**
 * Executes one remote command on this device and returns a JSON result string.
 *
 * Enforcement has four independent layers, mirroring the Windows agent
 * and protocol.md — conflating them was a false-success bug (UNLOCK_APP
 * used to clear a permanent BLOCK_APP):
 * - command locks (LOCK_APP): device-local, persisted, survive rule
 *   syncs; only UNLOCK_APP / ALLOW_APP removes them.
 * - backend rules (app_rules): synced from Supabase every poll and
 *   persisted locally, so scheduled blocks enforce offline and after
 *   restarts. BLOCK_APP enforces immediately via a local block that
 *   the next sync hands over to the backend row command-engine wrote
 *   at issue time.
 * - TEMP_LOCK expiries: persisted per package, auto-unlock on expiry.
 * - ALLOW_APP clears every layer for the package (command-engine has
 *   already deleted the backend rows at issue time).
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

    // Cache for the persisted backend rules, keyed by the raw JSON so
    // a sync by CommandService is picked up without re-decoding on
    // every accessibility event.
    private var cachedRulesRaw: String? = null
    private var cachedRules: List<AppRule> = emptyList()

    init {
        migrateLegacyBlockList()
    }

    /**
     * Builds before the layer split stored LOCK_APP and BLOCK_APP in
     * one "blocked_packages" set. Move those entries to command locks:
     * UNLOCK_APP/ALLOW_APP still clear them (as the old build did),
     * and a legacy BLOCK_APP is re-covered by the backend rule
     * command-engine wrote for it on the next rule sync.
     */
    private fun migrateLegacyBlockList() {
        val legacy = prefs.getStringSet(LEGACY_BLOCKED, null) ?: return
        val locks = prefs.getStringSet(COMMAND_LOCKS, emptySet())!!.toMutableSet()
        locks.addAll(legacy)
        prefs.edit().putStringSet(COMMAND_LOCKS, locks).remove(LEGACY_BLOCKED).apply()
    }

    private fun Map<String, JsonElement>.str(vararg keys: String): String? =
        keys.firstNotNullOfOrNull { this[it]?.jsonPrimitive?.contentOrNull }
            ?.takeIf { it.isNotEmpty() }

    private fun Map<String, JsonElement>.long(key: String): Long? =
        this[key]?.jsonPrimitive?.let { it.longOrNull ?: it.contentOrNull?.toLongOrNull() }

    private fun Map<String, JsonElement>.dbl(key: String): Double? =
        this[key]?.jsonPrimitive?.let { it.doubleOrNull ?: it.contentOrNull?.toDoubleOrNull() }

    fun execute(cmd: Command): String {
        val payload = cmd.payload
        return when (cmd.type) {
            CommandType.PING.name -> """{"device":"${Build.MODEL}","sdk":${Build.VERSION.SDK_INT}}"""
            CommandType.GET_INSTALLED_APPS.name -> json.encodeToString(installedApps())
            CommandType.GET_USAGE.name -> json.encodeToString(usageLast24h())
            CommandType.LOCK_APP.name -> {
                val pkg = payload.str("package_name", "package", "app_id", "executable")
                    ?: error("missing payload.package_name")
                // Device-local command lock, persisted apart from
                // backend rules so a rule sync cannot silently
                // cancel it (protocol.md).
                addToSet(COMMAND_LOCKS, pkg)
                """{"ok":true,"package":"$pkg","locked":true}"""
            }
            CommandType.BLOCK_APP.name -> {
                val pkg = payload.str("package_name", "package", "app_id", "executable")
                    ?: error("missing payload.package_name")
                // command-engine wrote the persistent app_rules row
                // when the command was issued; this local block
                // enforces immediately and the next rule sync hands
                // over to that backend row. A permanent block
                // supersedes any TEMP_LOCK for the package.
                addToSet(LOCAL_BLOCKS, pkg)
                prefs.edit().remove(tempKey(pkg)).apply()
                val ruleId = payload.str("rule_id")
                if (ruleId != null)
                    """{"ok":true,"package":"$pkg","locked":true,"rule_id":"$ruleId"}"""
                else """{"ok":true,"package":"$pkg","locked":true}"""
            }
            CommandType.UNLOCK_APP.name -> {
                val pkg = payload.str("package_name", "package", "app_id", "executable")
                    ?: error("missing payload.package_name")
                // Removes the LOCK_APP command lock only; a backend
                // block rule or TEMP_LOCK still applies afterwards,
                // and the result reports the real remaining state.
                removeFromSet(COMMAND_LOCKS, pkg)
                """{"ok":true,"package":"$pkg","locked":${isBlocked(pkg)}}"""
            }
            CommandType.ALLOW_APP.name -> {
                val pkg = payload.str("package_name", "package", "app_id", "executable")
                    ?: error("missing payload.package_name")
                // command-engine deleted the backend block rows at
                // issue time; clear every local layer too (command
                // lock, TEMP_LOCK, local block, and this package's
                // synced rules) so the app really becomes usable
                // without waiting for the next sync.
                removeFromSet(COMMAND_LOCKS, pkg)
                removeFromSet(LOCAL_BLOCKS, pkg)
                prefs.edit().remove(tempKey(pkg)).apply()
                dropBackendRulesFor(pkg)
                val ruleId = payload.str("rule_id")
                val locked = isBlocked(pkg)
                if (ruleId != null)
                    """{"ok":true,"package":"$pkg","locked":$locked,"rule_id":"$ruleId"}"""
                else """{"ok":true,"package":"$pkg","locked":$locked}"""
            }
            CommandType.TEMP_LOCK.name -> {
                val pkg = payload.str("package_name", "package", "app_id", "executable")
                    ?: error("missing payload.package_name")
                val seconds = payload.long("duration_seconds")
                    ?: error("TEMP_LOCK requires duration_seconds between 1 and 2592000 (30 days)")
                require(seconds in 1..30L * 24 * 3600) {
                    "TEMP_LOCK requires duration_seconds between 1 and 2592000 (30 days)"
                }
                val until = tempLock(pkg, seconds)
                if (until == null)
                    """{"ok":true,"package":"$pkg","locked":true,"permanent":true}"""
                else """{"ok":true,"package":"$pkg","locked":true,"locked_until":"${Instant.ofEpochMilli(until)}"}"""
            }
            // LOCK_DEVICE is real via Device Admin lockNow() (ported
            // from the Claude ControlMe version, 2026-12-14 merge) —
            // but only while the device owner keeps ControlMe enabled
            // as a device admin. Otherwise fail honestly, never fake it.
            CommandType.LOCK_DEVICE.name -> {
                check(com.controlme.agent.receiver.DeviceAdminReceiver.lockNow(context)) {
                    "ENFORCEMENT_UNAVAILABLE: Device Admin is not enabled on this device; " +
                        "enable ControlMe in Settings > Security > Device admin apps"
                }
                """{"ok":true,"locked":true,"via":"device_admin"}"""
            }
            // Remote navigation via the Accessibility service the owner
            // enabled for app blocking. Success only when the system
            // confirms the global action ran.
            CommandType.PRESS_HOME.name -> {
                val service = AppBlocker.instance
                    ?: error("ENFORCEMENT_UNAVAILABLE: Accessibility service is not enabled on this device")
                check(service.pressHome()) { "PRESS_HOME was not performed by the system" }
                """{"ok":true,"action":"home"}"""
            }
            CommandType.PRESS_BACK.name -> {
                val service = AppBlocker.instance
                    ?: error("ENFORCEMENT_UNAVAILABLE: Accessibility service is not enabled on this device")
                check(service.pressBack()) { "PRESS_BACK was not performed by the system" }
                """{"ok":true,"action":"back"}"""
            }
            CommandType.UNLOCK_DEVICE.name ->
                error("NOT_SUPPORTED: unlocking a secured device remotely is not possible; the user must unlock on the device")
            CommandType.STOP_SCREEN_SHARE.name -> {
                prefs.edit()
                    .putBoolean("screen_share_consent", false)
                    .putBoolean("screen_sharing", false)
                    .apply()
                """{"screen_share":"stopped","consent_cleared":true}"""
            }
            CommandType.START_SCREEN_SHARE.name -> {
                check(prefs.getBoolean("screen_share_consent", false)) {
                    "Screen share denied: device owner has not granted consent in the app."
                }
                // Prove capture actually works before claiming success:
                // a test frame must capture AND upload. The frame loop
                // in CommandService then streams every ~2s for 10 min.
                val jpeg = captureBlocking()
                    ?: error("ENFORCEMENT_UNAVAILABLE: screen capture failed (${prefs.getString("screen_last_error", "unknown")})")
                check(uploadFrame(jpeg)) { "Screen frame upload failed" }
                prefs.edit()
                    .putBoolean("screen_sharing", true)
                    .putLong("screen_sharing_since", System.currentTimeMillis())
                    .apply()
                """{"screen_share":"started"}"""
            }
            CommandType.TAKE_SCREENSHOT.name -> {
                check(prefs.getBoolean("screen_share_consent", false)) {
                    "Screenshot denied: device owner has not granted screen consent in the app."
                }
                val jpeg = captureBlocking()
                    ?: error("ENFORCEMENT_UNAVAILABLE: screen capture failed (${prefs.getString("screen_last_error", "unknown")})")
                check(uploadFrame(jpeg)) { "Screenshot upload failed" }
                """{"screenshot":"uploaded"}"""
            }
            CommandType.REMOTE_INPUT.name -> {
                // Gated twice: the device owner must have turned on remote
                // control in the app (the command-engine also refuses to
                // queue this without a consented remote-input session).
                check(prefs.getBoolean("screen_remote_input", false)) {
                    "NOT_CONSENTED: remote control is off; the device owner must enable it in the app."
                }
                val service = AppBlocker.instance
                    ?: error("ENFORCEMENT_UNAVAILABLE: Accessibility service is not enabled on this device")
                val kind = payload.str("kind") ?: error("REMOTE_INPUT requires a kind")
                val x = payload.dbl("x") ?: 0.0
                val y = payload.dbl("y") ?: 0.0
                val ok = when (kind) {
                    "click" -> service.tapFraction(x, y)
                    "scroll" -> {
                        // positive dy = scroll down -> drag finger up
                        val dy = payload.long("dy") ?: 0L
                        val to = (y - if (dy >= 0) 0.25 else -0.25).coerceIn(0.05, 0.95)
                        service.swipeFraction(x, y, x, to)
                    }
                    "swipe" -> service.swipeFraction(x, y, payload.dbl("x2") ?: x, payload.dbl("y2") ?: y)
                    "text" -> service.typeText(payload.str("text") ?: "")
                    // Android has no system-wide key injection without being an
                    // IME; map only Esc -> Back, the rest are unsupported.
                    "key" -> when (payload.long("code")?.toInt()) {
                        27 -> service.pressBack()
                        else -> error("NOT_SUPPORTED: key events aren't injectable on Android; use taps or text.")
                    }
                    else -> error("REMOTE_INPUT unknown kind: $kind")
                }
                check(ok) { "NOT_SUPPORTED: remote $kind could not be performed on this device" }
                """{"ok":true,"input":"$kind"}"""
            }
            else -> error("unknown command type: ${cmd.type}")
        }
    }

    fun isBlocked(packageName: String): Boolean {
        if (prefs.getStringSet(COMMAND_LOCKS, emptySet())?.contains(packageName) == true)
            return true
        if (prefs.getStringSet(LOCAL_BLOCKS, emptySet())?.contains(packageName) == true)
            return true
        if (backendRules().any { it.pkg == packageName && it.isActiveNow() })
            return true
        if (isLimitReached(packageName)) return true
        val until = prefs.getLong(tempKey(packageName), 0L)
        if (until <= 0L) return false
        if (until > System.currentTimeMillis()) return true
        // TEMP_LOCK expired: auto-unlock (also after a restart that
        // spanned the expiry, since the expiry is persisted).
        prefs.edit().remove(tempKey(packageName)).apply()
        return false
    }

    // ---- daily usage limits (set by the controller) ----
    private var cachedLimitsRaw: String? = null
    private var cachedLimits: List<UsageLimit> = emptyList()

    /** Persist the limits from the last successful sync (survives restarts). */
    fun syncUsageLimits(limits: List<UsageLimit>) {
        prefs.edit().putString(USAGE_LIMITS, json.encodeToString(limits)).apply()
        cachedLimitsRaw = null
    }

    fun usageLimits(): List<UsageLimit> {
        val raw = prefs.getString(USAGE_LIMITS, null)
        if (raw == cachedLimitsRaw) return cachedLimits
        cachedLimitsRaw = raw
        cachedLimits = if (raw.isNullOrBlank()) emptyList()
            else runCatching { json.decodeFromString<List<UsageLimit>>(raw) }.getOrDefault(emptyList())
        return cachedLimits
    }

    /** True when this app has a daily limit and today's use reached it.
     *  Without Usage Access there are no numbers, so nothing is blocked. */
    fun isLimitReached(packageName: String): Boolean {
        val lim = usageLimits().firstOrNull { it.appKey == packageName } ?: return false
        val used = UsageTracker.todaySeconds(context)[packageName] ?: return false
        return used >= lim.dailyMinutes * 60L
    }

    /**
     * Replace the synced backend rules with a fresh fetch and persist
     * them, so enforcement survives restarts and network outages.
     * A local BLOCK_APP block is dropped only once the backend fetch
     * shows a blocking rule for that package (command-engine wrote
     * that row at issue time, so the backend layer now covers it);
     * an empty or RLS-filtered fetch therefore cannot silently
     * unblock an app the device was told to block. ALLOW_APP is the
     * path that clears a block outright. Command locks and
     * TEMP_LOCKs are separate layers and are never touched here.
     */
    fun syncBackendRules(rules: List<AppRule>) {
        val covered = rules.filter { it.isBlocking }.mapNotNull { it.pkg }.toSet()
        val local = prefs.getStringSet(LOCAL_BLOCKS, emptySet())!!.toMutableSet()
        if (local.removeAll(covered)) {
            prefs.edit().putStringSet(LOCAL_BLOCKS, local).apply()
        }
        prefs.edit().putString(BACKEND_RULES, json.encodeToString(rules)).apply()
        cachedRulesRaw = null // force re-decode on next read
        pruneExpiredTempLocks()
    }

    /** The last synced backend rules (empty before the first sync). */
    fun backendRules(): List<AppRule> {
        val raw = prefs.getString(BACKEND_RULES, null)
        if (raw == cachedRulesRaw) return cachedRules
        cachedRulesRaw = raw
        cachedRules = if (raw.isNullOrBlank()) emptyList()
            else runCatching { json.decodeFromString<List<AppRule>>(raw) }
                .getOrDefault(emptyList())
        return cachedRules
    }

    private fun dropBackendRulesFor(packageName: String) {
        val kept = backendRules().filter { it.pkg != packageName }
        prefs.edit().putString(BACKEND_RULES, json.encodeToString(kept)).apply()
        cachedRulesRaw = null
    }

    private fun pruneExpiredTempLocks() {
        val now = System.currentTimeMillis()
        val editor = prefs.edit()
        var changed = false
        for ((key, value) in prefs.all) {
            if (key.startsWith(TEMP_PREFIX) && value is Long && value <= now) {
                editor.remove(key)
                changed = true
            }
        }
        if (changed) editor.apply()
    }

    private fun tempKey(packageName: String) = "$TEMP_PREFIX$packageName"

    /** TEMP_LOCK: returns the expiry epoch-ms, or null when a
     *  permanent/scheduled block already covers the package (left
     *  untouched, so a temp lock cannot downgrade it). A LOCK_APP
     *  command lock is a separate layer and does not count as
     *  permanent cover, matching the Windows agent: the temp lock
     *  still applies after a later UNLOCK_APP. Re-issuing extends,
     *  never shortens. */
    private fun tempLock(packageName: String, durationSeconds: Long): Long? {
        if (prefs.getStringSet(LOCAL_BLOCKS, emptySet())?.contains(packageName) == true)
            return null
        if (backendRules().any { it.pkg == packageName && it.isBlocking })
            return null
        val until = maxOf(
            System.currentTimeMillis() + durationSeconds * 1000,
            prefs.getLong(tempKey(packageName), 0L)
        )
        prefs.edit().putLong(tempKey(packageName), until).apply()
        return until
    }

    private fun addToSet(key: String, value: String) {
        val set = prefs.getStringSet(key, emptySet())!!.toMutableSet()
        set.add(value)
        prefs.edit().putStringSet(key, set).apply()
    }

    private fun removeFromSet(key: String, value: String) {
        val set = prefs.getStringSet(key, emptySet())!!.toMutableSet()
        if (set.remove(value)) prefs.edit().putStringSet(key, set).apply()
    }

    /** Unlinking: forget every lock, rule and limit. The confirmation
     *  text promises this; before, they stayed enforced with nobody left
     *  who could lift them. */
    fun clearAll() {
        val editor = prefs.edit()
        prefs.all.keys.filter { it.startsWith(TEMP_PREFIX) }.forEach { editor.remove(it) }
        listOf(LEGACY_BLOCKED, COMMAND_LOCKS, LOCAL_BLOCKS, BACKEND_RULES, USAGE_LIMITS).forEach { editor.remove(it) }
        editor.apply()
        cachedRulesRaw = null; cachedRules = emptyList()
        cachedLimitsRaw = null; cachedLimits = emptyList()
    }

    /** One thing that currently stops an app, for the device owner's
     *  own home screen (transparency: they always see what is locked
     *  and why, and until when). */
    data class Restriction(
        val pkg: String,
        val label: String,
        val kind: String,          // "temp" | "lock" | "block" | "rule" | "limit"
        val untilMs: Long = 0L,    // temp locks: when it opens again
        val limitMinutes: Int = 0  // daily limits
    )

    fun activeRestrictions(): List<Restriction> {
        val out = LinkedHashMap<String, Restriction>()
        fun label(pkg: String) = UsageTracker.labelOf(context, pkg)
        val now = System.currentTimeMillis()
        for ((key, value) in prefs.all) {
            if (key.startsWith(TEMP_PREFIX) && value is Long && value > now) {
                val pkg = key.removePrefix(TEMP_PREFIX)
                out[pkg] = Restriction(pkg, label(pkg), "temp", untilMs = value)
            }
        }
        prefs.getStringSet(COMMAND_LOCKS, emptySet())!!.forEach { pkg ->
            out.getOrPut(pkg) { Restriction(pkg, label(pkg), "lock") }
        }
        prefs.getStringSet(LOCAL_BLOCKS, emptySet())!!.forEach { pkg ->
            out.getOrPut(pkg) { Restriction(pkg, label(pkg), "block") }
        }
        backendRules().filter { it.isActiveNow() }.mapNotNull { it.pkg }.forEach { pkg ->
            out.getOrPut(pkg) { Restriction(pkg, label(pkg), "rule") }
        }
        usageLimits().forEach { lim ->
            if (isLimitReached(lim.appKey)) {
                out.getOrPut(lim.appKey) {
                    Restriction(lim.appKey, lim.appLabel ?: label(lim.appKey), "limit", limitMinutes = lim.dailyMinutes)
                }
            }
        }
        return out.values.toList()
    }

    companion object {
        private const val LEGACY_BLOCKED = "blocked_packages"
        private const val COMMAND_LOCKS = "command_locks"
        private const val LOCAL_BLOCKS = "local_blocks"
        private const val BACKEND_RULES = "backend_rules"
        private const val USAGE_LIMITS = "usage_limits"
        private const val TEMP_PREFIX = "temp_blocked_until:"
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

    /** Capture one JPEG frame, blocking up to 6s. Null on failure
     * (reason in prefs screen_last_error). */
    private fun captureBlocking(): ByteArray? {
        val service = AppBlocker.instance ?: run {
            prefs.edit().putString("screen_last_error", "accessibility_off").apply()
            return null
        }
        val latch = java.util.concurrent.CountDownLatch(1)
        var result: ByteArray? = null
        service.captureJpeg { jpeg -> result = jpeg; latch.countDown() }
        latch.await(6, java.util.concurrent.TimeUnit.SECONDS)
        return result
    }

    private fun uploadFrame(jpeg: ByteArray): Boolean {
        val client = com.controlme.agent.data.SupabaseClient(
            { com.controlme.agent.data.DeviceTokenStore.load(context) }
        )
        return runCatching { client.uploadScreenFrame(jpeg) }.getOrDefault(false)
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
