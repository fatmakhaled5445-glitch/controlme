package com.controlme.agent.data

import com.controlme.agent.BuildConfig
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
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

    /** Fetch commands for this device that are still Pending. */
    fun fetchPendingCommands(deviceId: String): List<Command> {
        val req = request(
            "commands?device_id=eq.$deviceId&status=eq.Pending&order=created_at.asc"
        ).get().build()
        http.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return emptyList()
            return json.decodeFromString(resp.body?.string().orEmpty())
        }
    }

    /** Post an acknowledgement: status transition + optional result/error. */
    fun ackCommand(commandId: String, ack: CommandAck): Boolean {
        val body = json.encodeToString(ack)
            .toRequestBody("application/json".toMediaType())
        val req = request("commands?id=eq.$commandId")
            .patch(body).build()
        http.newCall(req).execute().use { return it.isSuccessful }
    }

    /** Heartbeat: update last_seen_at so the dashboard shows the device online. */
    fun heartbeat(deviceId: String): Boolean {
        val body = """{"last_seen_at":"now()"}"""
            .toRequestBody("application/json".toMediaType())
        val req = request("devices?id=eq.$deviceId")
            .patch(body).build()
        http.newCall(req).execute().use { return it.isSuccessful }
    }
}
