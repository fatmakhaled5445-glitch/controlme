package com.controlme.agent.data

import com.controlme.agent.BuildConfig
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.util.concurrent.TimeUnit

/**
 * ControlMe backend client via the command-engine Edge Function.
 *
 * Option B authentication: this device holds only its own device token
 * (cm_live_…, pasted once on the home screen, Keystore-encrypted at
 * rest — see DeviceTokenStore). It never holds the owner's credentials
 * and never talks to PostgREST tables directly: poll, ack, heartbeat,
 * rules and the FCM-token upload all go through command-engine, which
 * verifies the token belongs to this device and acts with the service
 * role behind RLS. The anon key is the Supabase gateway `apikey` only.
 *
 * Server URL/key come from BuildConfig (local.properties at build
 * time); nothing is hardcoded.
 */
class SupabaseClient(
    private val deviceTokenProvider: () -> String?,
    private val baseUrl: String = BuildConfig.SUPABASE_URL,
    private val anonKey: String = BuildConfig.SUPABASE_ANON_KEY
) {
    private val json = Json { ignoreUnknownKeys = true }
    private val http = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .build()

    /** Linked = server config present AND a device token saved. */
    val isConfigured: Boolean
        get() = baseUrl.isNotBlank() && anonKey.isNotBlank() && deviceTokenProvider() != null

    private fun request(path: String): Request.Builder =
        Request.Builder()
            .url("$baseUrl/functions/v1/command-engine/$path")
            .header("apikey", anonKey)
            .header("Authorization", "Bearer ${deviceTokenProvider() ?: anonKey}")
            .header("Content-Type", "application/json")

    /** Executes a request and parses the JSON object body, or null on
     * any failure (including 401 — a revoked token must read as a
     * failed fetch, never as an empty result). */
    private fun executeJson(req: Request): JsonObject? {
        http.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return null
            val body = resp.body?.string().orEmpty()
            if (body.isBlank()) return null
            return runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull()
        }
    }

    /**
     * Fetch commands this device still has to act on: pending, plus
     * delivered/executing left behind by a run that stopped before the
     * terminal ack. The token names the device server-side, so no
     * device_id is sent. Returns an empty list only on a successful
     * fetch with nothing actionable... except the caller cannot tell
     * failure from empty here — pollOnce treats a thrown/failed cycle
     * via heartbeat failure, and commands simply retry next cycle.
     */
    fun fetchActionableCommands(): List<Command> {
        val doc = executeJson(
            request("commands?status=pending,delivered,executing").get().build()
        ) ?: return emptyList()
        val arr = doc["commands"]?.jsonArray ?: return emptyList()
        return arr.mapNotNull {
            runCatching { json.decodeFromJsonElement(Command.serializer(), it) }.getOrNull()
        }
    }

    /**
     * Fetch the current app rules for this device. Returns null when
     * the fetch failed (caller keeps enforcing the last synced rules);
     * an empty list is a real answer — the backend has no rules — and
     * must replace the synced set.
     */
    fun fetchAppRules(): List<AppRule>? {
        val doc = executeJson(request("device/rules").get().build()) ?: return null
        val arr = doc["rules"]?.jsonArray ?: return null
        return arr.mapNotNull {
            runCatching { json.decodeFromJsonElement(AppRule.serializer(), it) }.getOrNull()
        }
    }

    /**
     * Rules plus daily limits in one request. Null on failure (callers
     * keep what they last synced); an empty list is a real answer.
     * Older servers return no "limits" key — that reads as no limits.
     */
    fun fetchRulesAndLimits(): Pair<List<AppRule>, List<UsageLimit>>? {
        val doc = executeJson(request("device/rules").get().build()) ?: return null
        val arr = doc["rules"]?.jsonArray ?: return null
        val rules = arr.mapNotNull {
            runCatching { json.decodeFromJsonElement(AppRule.serializer(), it) }.getOrNull()
        }
        val limits = (doc["limits"] as? kotlinx.serialization.json.JsonArray)?.mapNotNull {
            runCatching { json.decodeFromJsonElement(UsageLimit.serializer(), it) }.getOrNull()
        } ?: emptyList()
        return rules to limits
    }

    /**
     * Upload this device's own screen time for [day]. True only when the
     * engine confirms ({ok:true}); callers record "uploaded" only then.
     */
    fun uploadUsage(
        day: String,
        apps: List<com.controlme.agent.service.UsageTracker.AppUsage>,
        snap: com.controlme.agent.service.UsageTracker.Snapshot? = null,
        blocked: Map<String, Int> = emptyMap()
    ): Boolean {
        val obj = buildJsonObject {
            put("day", day)
            if (snap != null) put("stats", buildJsonObject {
                put("unlocks", snap.unlocks)
                put("screen_ons", snap.screenOns)
                put("first_use_ms", snap.firstUseMs)
                put("last_use_ms", snap.lastUseMs)
                put("hourly", kotlinx.serialization.json.buildJsonArray {
                    snap.hourly.forEach { add(JsonPrimitive(it)) }
                })
                put("opens", buildJsonObject { snap.opens.forEach { (k, v) -> put(k, v) } })
                put("blocked", buildJsonObject { blocked.forEach { (k, v) -> put(k, v) } })
            })
            put("items", kotlinx.serialization.json.buildJsonArray {
                apps.take(100).forEach { a ->
                    add(buildJsonObject {
                        put("app_key", a.pkg)
                        put("app_label", a.label)
                        put("seconds", a.seconds)
                    })
                }
            })
        }
        val body = obj.toString().toRequestBody("application/json".toMediaType())
        val doc = executeJson(request("device/usage").post(body).build()) ?: return false
        return doc["ok"]?.jsonPrimitive?.booleanOrNull == true
    }

    /**
     * Upload small PNG icons for apps (base64). Cosmetic only, so the
     * dashboard/Windows analytics can show real icons. Goes to the separate
     * `app-icons` function (device-token auth), never the command engine.
     * True only on the function's { ok:true }.
     */
    fun uploadIcons(icons: List<Pair<String, String>>): Boolean {
        if (icons.isEmpty()) return true
        val token = deviceTokenProvider() ?: return false
        val obj = buildJsonObject {
            put("icons", kotlinx.serialization.json.buildJsonArray {
                icons.take(300).forEach { (key, png) ->
                    add(buildJsonObject { put("app_key", key); put("png", png) })
                }
            })
        }
        val body = obj.toString().toRequestBody("application/json".toMediaType())
        val req = Request.Builder()
            .url("$baseUrl/functions/v1/app-icons")
            .header("apikey", anonKey)
            .header("Authorization", "Bearer $token")
            .header("Content-Type", "application/json")
            .post(body).build()
        val doc = executeJson(req) ?: return false
        return doc["ok"]?.jsonPrimitive?.booleanOrNull == true
    }

    /**
     * Post an acknowledgement through the engine. True only when the
     * function confirms the transition (200); a 409 (rejected
     * transition) or 401 (revoked token) is a false, so the stored
     * outcome is kept and retried/reported honestly.
     */
    fun ackCommand(commandId: String, ack: CommandAck): Boolean {
        val obj = buildJsonObject {
            put("status", ack.status)
            ack.result?.let { r ->
                put("result", runCatching { json.parseToJsonElement(r) }
                    .getOrElse { JsonPrimitive(r) })
            }
            ack.error?.let { put("error", it) }
        }
        val body = obj.toString().toRequestBody("application/json".toMediaType())
        val req = request("commands/$commandId/ack").post(body).build()
        http.newCall(req).execute().use { resp -> return resp.isSuccessful }
    }

    /**
     * Uploads this device's FCM registration token so command-engine
     * can wake the agent with a push. True only on the function's
     * explicit {ok:true}; the caller retries each cycle until it lands.
     */
    fun updateFcmToken(token: String): Boolean {
        val body = buildJsonObject { put("fcm_token", token) }
            .toString().toRequestBody("application/json".toMediaType())
        val doc = executeJson(request("device/fcm-token").post(body).build())
            ?: return false
        return doc["ok"]?.jsonPrimitive?.booleanOrNull == true
    }

    // -----------------------------------------------------------------
    // Pairing (6-digit code + on-device approval). These calls run
    // before the device has a token: start needs no credential, the
    // rest authenticate with the pair secret issued by start.
    // -----------------------------------------------------------------

    data class PairStart(
        val pairingId: String,
        val code: String,
        val pairSecret: String,
        val expiresAt: String
    )

    data class PairStatus(
        val status: String,
        val controllerEmail: String? = null,
        val deviceName: String? = null,
        val token: String? = null
    )

    private fun pairRequest(path: String, pairSecret: String? = null): Request.Builder {
        val b = Request.Builder()
            .url("$baseUrl/functions/v1/command-engine/$path")
            .header("apikey", anonKey)
            .header("Content-Type", "application/json")
        if (pairSecret != null) b.header("x-pair-secret", pairSecret)
        return b
    }

    fun pairStart(model: String, osVersion: String): PairStart? {
        val body = buildJsonObject {
            put("platform", "android")
            put("device_info", buildJsonObject {
                put("model", model)
                put("os_version", osVersion)
                put("agent_version", "android-" + BuildConfig.VERSION_NAME)
            })
        }.toString().toRequestBody("application/json".toMediaType())
        val doc = executeJson(pairRequest("pair/start").post(body).build()) ?: return null
        val id = doc["pairing_id"]?.jsonPrimitive?.content ?: return null
        val code = doc["code"]?.jsonPrimitive?.content ?: return null
        val secret = doc["pair_secret"]?.jsonPrimitive?.content ?: return null
        return PairStart(id, code, secret, doc["expires_at"]?.jsonPrimitive?.content ?: "")
    }

    fun pairStatus(pairingId: String, pairSecret: String): PairStatus? {
        val doc = executeJson(
            pairRequest("pair/status?pairing_id=$pairingId", pairSecret).get().build()
        ) ?: return null
        return PairStatus(
            status = doc["status"]?.jsonPrimitive?.content ?: return null,
            controllerEmail = doc["controller_email"]?.jsonPrimitive?.content,
            deviceName = doc["device_name"]?.jsonPrimitive?.content,
            token = doc["token"]?.jsonPrimitive?.content
        )
    }

    fun pairApprove(pairingId: String, pairSecret: String): Boolean {
        val body = buildJsonObject { put("pairing_id", pairingId) }
            .toString().toRequestBody("application/json".toMediaType())
        val doc = executeJson(pairRequest("pair/approve", pairSecret).post(body).build())
            ?: return false
        return doc["ok"]?.jsonPrimitive?.booleanOrNull == true
    }

    fun pairReject(pairingId: String, pairSecret: String): Boolean {
        val body = buildJsonObject { put("pairing_id", pairingId) }
            .toString().toRequestBody("application/json".toMediaType())
        val doc = executeJson(pairRequest("pair/reject", pairSecret).post(body).build())
            ?: return false
        return doc["ok"]?.jsonPrimitive?.booleanOrNull == true
    }

    /** Record this device's screen-share consent on the server. The
     * engine refuses START_SCREEN_SHARE without it, so the in-app
     * switch must land here, not just in local prefs. */
    fun setScreenConsent(granted: Boolean, remoteInput: Boolean = false): Boolean {
        val body = buildJsonObject {
            put("granted", granted)
            put("remote_input", remoteInput)
        }.toString().toRequestBody("application/json".toMediaType())
        val doc = executeJson(request("device/screen-consent").post(body).build())
            ?: return false
        return doc["ok"]?.jsonPrimitive?.booleanOrNull == true
    }

    /** Upload one JPEG frame during a consented share session. */
    fun uploadScreenFrame(jpeg: ByteArray): Boolean {
        val b64 = android.util.Base64.encodeToString(jpeg, android.util.Base64.NO_WRAP)
        val body = buildJsonObject { put("jpeg_base64", b64) }
            .toString().toRequestBody("application/json".toMediaType())
        val doc = executeJson(request("device/screen-frame").post(body).build())
            ?: return false
        return doc["ok"]?.jsonPrimitive?.booleanOrNull == true
    }

    /** Heartbeat via the engine: stamps this device online only for
     * the token's own device. True only on {ok:true}. */
    fun heartbeat(): Boolean {
        val body = buildJsonObject { put("agent_version", "android-" + BuildConfig.VERSION_NAME) }
            .toString().toRequestBody("application/json".toMediaType())
        val doc = executeJson(request("device/heartbeat").post(body).build())
            ?: return false
        return doc["ok"]?.jsonPrimitive?.booleanOrNull == true
    }
}
