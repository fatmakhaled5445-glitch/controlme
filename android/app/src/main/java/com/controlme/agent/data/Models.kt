package com.controlme.agent.data

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

/** Must match the backend command_status enum exactly. */
enum class CommandStatus {
    Pending, Delivered, Executing, Success, Failed, Expired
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
    val deviceId: String,
    val type: String,               // CommandType name
    // JsonElement, not String: payloads legitimately contain numbers
    // (TEMP_LOCK duration_seconds); Map<String,String> fails to parse them.
    val payload: Map<String, JsonElement> = emptyMap(),
    val status: String = "Pending", // CommandStatus name
    val createdAt: String? = null,
    val result: String? = null,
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
