package com.controlme.agent.data

import com.controlme.agent.BuildConfig
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.time.Instant
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.util.concurrent.TimeUnit

/**
 * Minimal Supabase REST client (PostgREST).
 *
 * No URL/key is hardcoded: both come from BuildConfig, injected from
 * local.properties (supabase.url / supabase.anon.key). See README.md.
 * Auth: the agent signs in with Supabase Auth (email/password) and sends the
 * user's access token as Bearer; the anon key is sent as `apikey`.
 * RLS on the backend guarantees a device only sees its own commands.
 */
class SupabaseClient(
    private val accessTokenProvider: () -> String?,
    private val baseUrl: String = BuildConfig.SUPABASE_URL,
    private val anonKey: String = BuildConfig.SUPABASE_ANON_KEY
) {
    private val json = Json { ignoreUnknownKeys = true }
    private val http = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .build()

    val isConfigured: Boolean get() = baseUrl.isNotBlank() && anonKey.isNotBlank()

    private fun request(path: String): Request.Builder =
        Request.Builder()
            .url("$baseUrl/rest/v1/$path")
            .header("apikey", anonKey)
            .header("Authorization", "Bearer ${accessTokenProvider() ?: anonKey}")
            .header("Content-Type", "application/json")

    /**
     * Fetch commands this device still has to act on: pending, plus
     * delivered/executing left behind by a run that stopped before the
     * terminal ack (fetching only pending stranded those rows
     * non-terminal forever, and the stored outcome could never be
     * re-acked).
     */
    fun fetchActionableCommands(deviceId: String): List<Command> {
        val req = request(
            // command_status enum is lowercase; eq.Pending is rejected.
            "commands?device_id=eq.$deviceId&status=in.(pending,delivered,executing)&order=created_at.asc&limit=20"
        ).get().build()
        http.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return emptyList()
            val body = resp.body?.string().orEmpty()
            if (body.isBlank()) return emptyList()
            return json.decodeFromString(body)
        }
    }

    /**
     * Fetch the current app rules for this device. Returns null when
     * the fetch failed (caller keeps enforcing the last synced rules);
     * an empty list is a real answer — the backend has no rules — and
     * must replace the synced set, or deleting the last rule would
     * never unblock the app here. Same contract as the Windows
     * agent's FetchAppRulesAsync.
     */
    fun fetchAppRules(deviceId: String): List<AppRule>? {
        return runCatching {
            val req = request("app_rules?device_id=eq.$deviceId&select=*").get().build()
            http.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) return null
                val body = resp.body?.string().orEmpty()
                if (body.isBlank()) return null
                json.decodeFromString<List<AppRule>>(body)
            }
        }.getOrNull()
    }

    /** Post an acknowledgement: status transition + optional result/error. */
    fun ackCommand(commandId: String, ack: CommandAck): Boolean {
        // result is a jsonb column: send the executor's JSON as an object,
        // not as a quoted string.
        val obj = buildJsonObject {
            put("status", ack.status)
            ack.result?.let { r ->
                put("result", runCatching { json.parseToJsonElement(r) }
                    .getOrElse { JsonPrimitive(r) })
            }
            ack.error?.let { put("error", it) }
        }
        val body = obj.toString()
            .toRequestBody("application/json".toMediaType())
        // Ask PostgREST to return the updated row: a PATCH that RLS
        // filters to zero rows still returns a success status, so the
        // status code alone would claim an ack that never landed.
        val req = request("commands?id=eq.$commandId")
            .header("Prefer", "return=representation")
            .patch(body).build()
        http.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return false
            val rows = resp.body?.string()?.trim().orEmpty()
            return rows.startsWith("[") && rows != "[]"
        }
    }

    /**
     * Uploads this device's FCM registration token so command-engine can
     * wake the agent with a push instead of waiting for the next poll.
     * Same zero-row rule as the heartbeat: returns true only when the
     * updated row comes back, so an RLS-filtered PATCH (anon setup)
     * never counts as uploaded and the caller retries next cycle.
     */
    fun updateFcmToken(deviceId: String, token: String): Boolean {
        val body = buildJsonObject {
            put("fcm_token", token)
        }.toString().toRequestBody("application/json".toMediaType())
        val req = request("devices?id=eq.$deviceId")
            .header("Prefer", "return=representation")
            .patch(body).build()
        http.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return false
            val rows = resp.body?.string()?.trim().orEmpty()
            return rows.startsWith("[") && rows != "[]"
        }
    }

    /** Heartbeat: update last_seen_at so the dashboard shows the device online. */
    fun heartbeat(deviceId: String): Boolean {
        // "now()" as a JSON string is not a timestamptz and PostgREST
        // rejects it; send a real ISO-8601 instant (and status, like
        // the Windows agent).
        val body = buildJsonObject {
            put("status", "online")
            put("last_seen_at", Instant.now().toString())
        }.toString().toRequestBody("application/json".toMediaType())
        // Same zero-row trap as the ack PATCH: a heartbeat RLS filters
        // out still returns a success status, so require the updated
        // row back before calling the device online.
        val req = request("devices?id=eq.$deviceId")
            .header("Prefer", "return=representation")
            .patch(body).build()
        http.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return false
            val rows = resp.body?.string()?.trim().orEmpty()
            return rows.startsWith("[") && rows != "[]"
        }
    }
}
