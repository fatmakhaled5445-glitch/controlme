package com.controlme.agent.data

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import java.time.LocalDateTime
import java.time.LocalTime

/**
 * Backend `command_status` enum values are lowercase ('pending', ...).
 * Sending the Kotlin entry name ("Pending") makes PostgREST reject the
 * query/ack as an invalid enum value, so always send [wire].
 */
enum class CommandStatus(val wire: String) {
    Pending("pending"), Delivered("delivered"), Executing("executing"),
    Success("success"), Failed("failed"), Expired("expired")
}

enum class CommandType {
    LOCK_APP, UNLOCK_APP, BLOCK_APP, ALLOW_APP, TEMP_LOCK,
    LOCK_DEVICE, UNLOCK_DEVICE, PRESS_HOME, PRESS_BACK,
    GET_INSTALLED_APPS, GET_USAGE, PING
}

@Serializable
data class Device(
    val id: String,
    val userId: String? = null,
    val name: String,
    val platform: String = "android",
    val model: String? = null,
    val osVersion: String? = null,
    val lastSeenAt: String? = null,
    val isOnline: Boolean = false,
    val isManaged: Boolean = true
)

@Serializable
data class Command(
    val id: String,
    // DB columns are snake_case; without @SerialName the required
    // deviceId field never matches "device_id" and decoding every
    // command row throws, so the poll silently returns nothing.
    @SerialName("device_id") val deviceId: String,
    val type: String,               // CommandType name
    // JsonElement, not String: payloads legitimately contain numbers
    // (TEMP_LOCK duration_seconds) and booleans, and a
    // Map<String,String> fails to parse them.
    val payload: Map<String, JsonElement> = emptyMap(),
    val status: String = "pending", // backend command_status value
    @SerialName("created_at") val createdAt: String? = null,
    // Protocol: after expires_at the command must not be executed.
    @SerialName("expires_at") val expiresAt: String? = null,
    // result is jsonb (an object), not a string.
    val result: JsonElement? = null,
    val error: String? = null
)

@Serializable
data class AppInfo(
    val packageName: String,
    val label: String,
    val isBlocked: Boolean = false,
    val isSystemApp: Boolean = false
)

@Serializable
data class CommandAck(
    val status: String,
    val result: String? = null,
    val error: String? = null
)

@Serializable
data class UsageEntry(
    val packageName: String,
    val foregroundTimeMs: Long,
    val lastUsedMs: Long
)

/**
 * One backend `app_rules` row: persistent per-device app policy.
 *
 * Columns are snake_case (package_name / app_id / app_label); without
 * @SerialName a synced rule would decode with no package and never
 * enforce. Android keys on package_name; app_id is the Windows spelling
 * and only a fallback (a rule for this device carries package_name).
 *
 * `action` is the backend rule_action enum: lock/block enforce,
 * unlock/allow do not. `schedule` is optional jsonb, e.g.
 * {"type":"daily","start":"22:00","end":"07:00","days":[1,2,3,4,5]} —
 * the window in which the rule is ACTIVE (null = always active).
 * "days" uses ISO numbering (Mon=1 .. Sun=7) and names the day the
 * window STARTS, so an overnight Mon 22:00-07:00 window covers
 * Tue 06:00. Omit days for every day; a present-but-empty/invalid
 * days array means the rule is never active. Evaluated in device
 * local time, exactly like the Windows agent's AppRule.IsActiveAt.
 */
@Serializable
data class AppRule(
    val id: String? = null,
    @SerialName("device_id") val deviceId: String? = null,
    @SerialName("package_name") val packageName: String? = null,
    @SerialName("app_id") val appId: String? = null,
    @SerialName("app_label") val appLabel: String? = null,
    val action: String = "block",
    val schedule: JsonElement? = null
) {
    /** The Android package this rule governs, if it names one. */
    val pkg: String?
        get() = packageName?.takeIf { it.isNotBlank() }
            ?: appId?.takeIf { it.isNotBlank() }

    val isBlocking: Boolean get() = action == "lock" || action == "block"

    /** End of a one-off timed lock, if it is one. */
    val untilMs: Long? get() = ((schedule as? JsonObject)?.get("until") as? JsonPrimitive)?.contentOrNull
        ?.let { s -> runCatching { java.time.OffsetDateTime.parse(s).toInstant().toEpochMilli() }.getOrNull() }

    /** When the current lock window ends, for "opens at…". */
    fun opensAt(now: LocalDateTime = LocalDateTime.now()): Long? {
        untilMs?.let { return it }
        val end = parseTime((schedule as? JsonObject)?.get("end")) ?: return null
        var t = now.toLocalDate().atTime(end); if (!t.isAfter(now)) t = t.plusDays(1)
        return t.atZone(java.time.ZoneId.systemDefault()).toInstant().toEpochMilli()
    }

    fun isActiveNow(): Boolean = isActiveAt(LocalDateTime.now())

    fun isActiveAt(now: LocalDateTime): Boolean {
        if (!isBlocking) return false
        var start: LocalTime? = null
        var end: LocalTime? = null
        var days: Set<Int>? = null // null = every day
        val obj = schedule as? JsonObject
        if (obj != null) {
            // "For an hour": over once this instant passes.
            val until = untilMs
            if (until != null && now.atZone(java.time.ZoneId.systemDefault()).toInstant().toEpochMilli() >= until) return false
            val parsedStart = parseTime(obj["start"])
            val parsedEnd = parseTime(obj["end"])
            // Both ends must parse, like the Windows agent; otherwise
            // the rule has no time window and applies all day.
            if (parsedStart != null && parsedEnd != null) {
                start = parsedStart
                end = parsedEnd
            }
            val daysEl = obj["days"]
            if (daysEl is JsonArray) {
                days = daysEl.mapNotNull { (it as? JsonPrimitive)?.intOrNull }
                    .filter { it in 1..7 }.toSet()
            }
        }
        val time = now.toLocalTime()
        var windowStartDay = now.toLocalDate()
        val inWindow = when {
            start == null || end == null -> true
            // Overnight window (e.g. blocked 22:00-07:00): the
            // early-morning part belongs to the previous day's window.
            start > end -> when {
                time < end -> { windowStartDay = windowStartDay.minusDays(1); true }
                else -> time >= start
            }
            // Same-day window; start == end is a zero-length window
            // and is never active.
            else -> time >= start && time < end
        }
        if (!inWindow) return false
        if (days == null) return true
        // java.time DayOfWeek.value is ISO: Mon=1 .. Sun=7.
        return days.contains(windowStartDay.dayOfWeek.value)
    }

    private fun parseTime(el: JsonElement?): LocalTime? {
        val s = (el as? JsonPrimitive)?.contentOrNull ?: return null
        return runCatching { LocalTime.parse(s) }.getOrNull()
    }
}


/** Daily time limit for one app, set by the controller (minutes). */
@Serializable
data class UsageLimit(
    @SerialName("app_key") val appKey: String,
    @SerialName("app_label") val appLabel: String? = null,
    @SerialName("daily_minutes") val dailyMinutes: Int
)
