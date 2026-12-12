package com.controlme.agent.data

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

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
    LOCK_DEVICE, UNLOCK_DEVICE,
    GET_INSTALLED_APPS, GET_USAGE, PING, START_SCREEN_SHARE, STOP_SCREEN_SHARE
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
