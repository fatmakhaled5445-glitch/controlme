package com.controlme.agent.data

import android.content.Context
import com.controlme.agent.BuildConfig
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/** One of the signed-in owner's productivity rows, read-only on the phone. */
data class AccountTask(val id: String, val title: String, val done: Boolean)

/**
 * The OPTIONAL account layer: lets the phone's user sign in to their own
 * Mahameho account and read their productivity data (tasks). It is a
 * completely separate channel from the device agent:
 *
 *  - It authenticates with the owner's email/password against Supabase
 *    Auth and talks to PostgREST with the resulting user JWT, so RLS
 *    (owner_id = auth.uid()) limits it to that user's own rows.
 *  - It has NO command methods and never calls command-engine, so an
 *    account session can never issue or see device-control commands.
 *  - Conversely the device token (SupabaseClient) never reaches these
 *    tables, so it can never read account productivity data.
 *
 * All calls are blocking — invoke them from Dispatchers.IO, like
 * [SupabaseClient]. Server URL / anon key come from BuildConfig.
 */
class AccountClient(
    private val appContext: Context,
    private val baseUrl: String = BuildConfig.SUPABASE_URL,
    private val anonKey: String = BuildConfig.SUPABASE_ANON_KEY
) {
    private val jsonMedia = "application/json".toMediaType()
    private val http = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .build()

    val isConfigured: Boolean get() = baseUrl.isNotBlank() && anonKey.isNotBlank()
    fun isSignedIn(): Boolean = AccountStore.isSignedIn(appContext)
    fun email(): String? = AccountStore.load(appContext)?.email

    sealed interface AuthResult {
        data object Ok : AuthResult
        data class Error(val message: String) : AuthResult
    }

    /** Email + password sign-in. On success the session is stored (encrypted). */
    fun signIn(email: String, password: String): AuthResult = token(
        "grant_type=password",
        JSONObject().put("email", email.trim()).put("password", password)
    )

    /** Create a new account (Supabase may require email confirmation, depending on project settings). */
    fun signUp(email: String, password: String): AuthResult {
        val resp = post("$baseUrl/auth/v1/signup", JSONObject().put("email", email.trim()).put("password", password), bearer = null)
            ?: return AuthResult.Error("تعذّر الاتصال بالخادم.")
        if (!resp.first) return AuthResult.Error(authError(resp.second))
        // If the project returns a session immediately, store it; otherwise ask the user to confirm then sign in.
        val o = runCatching { JSONObject(resp.second) }.getOrNull()
        val access = o?.optString("access_token").orEmpty()
        val refresh = o?.optString("refresh_token").orEmpty()
        return if (access.isNotBlank() && refresh.isNotBlank()) {
            AccountStore.save(appContext, AccountStore.Session(access, refresh, emailOf(o, email)))
            AuthResult.Ok
        } else AuthResult.Error("اتبعتلك رسالة تأكيد على الإيميل. أكّديها وبعدين سجّلي الدخول.")
    }

    private fun token(grant: String, body: JSONObject): AuthResult {
        val resp = post("$baseUrl/auth/v1/token?$grant", body, bearer = null)
            ?: return AuthResult.Error("تعذّر الاتصال بالخادم.")
        if (!resp.first) return AuthResult.Error(authError(resp.second))
        val o = runCatching { JSONObject(resp.second) }.getOrNull()
            ?: return AuthResult.Error("رد غير متوقّع من الخادم.")
        val access = o.optString("access_token"); val refresh = o.optString("refresh_token")
        if (access.isBlank() || refresh.isBlank()) return AuthResult.Error("بيانات الدخول غير صحيحة.")
        AccountStore.save(appContext, AccountStore.Session(access, refresh, emailOf(o, body.optString("email"))))
        return AuthResult.Ok
    }

    /** Refresh the access token using the stored refresh token. Returns the new access token or null. */
    private fun refresh(): String? {
        val s = AccountStore.load(appContext) ?: return null
        val resp = post("$baseUrl/auth/v1/token?grant_type=refresh_token",
            JSONObject().put("refresh_token", s.refreshToken), bearer = null) ?: return null
        if (!resp.first) return null
        val o = runCatching { JSONObject(resp.second) }.getOrNull() ?: return null
        val access = o.optString("access_token"); val refresh = o.optString("refresh_token")
        if (access.isBlank()) return null
        AccountStore.save(appContext, AccountStore.Session(access, refresh.ifBlank { s.refreshToken }, s.email))
        return access
    }

    /** Sign out: best-effort server revoke, then clear ONLY the account store (device pairing untouched). */
    fun signOut() {
        val s = AccountStore.load(appContext)
        if (s != null) runCatching { post("$baseUrl/auth/v1/logout", JSONObject(), bearer = s.accessToken) }
        AccountStore.clear(appContext)
    }

    /**
     * The signed-in user's own tasks, newest-open first. Read-only here.
     * Returns null on a failed fetch (so the UI can say "couldn't load"
     * rather than show an empty list). Retries once after a token refresh
     * on 401.
     */
    fun fetchTasks(): List<AccountTask>? {
        val s = AccountStore.load(appContext) ?: return null
        val path = "$baseUrl/rest/v1/tasks?select=id,title,done&order=done.asc,sort.asc,created_at.asc"
        var access = s.accessToken
        var raw = get(path, access)
        if (raw == null) { access = refresh() ?: return null; raw = get(path, access) ?: return null }
        return runCatching {
            val arr = JSONArray(raw)
            (0 until arr.length()).map {
                val o = arr.getJSONObject(it)
                AccountTask(o.optString("id"), o.optString("title"), o.optBoolean("done"))
            }
        }.getOrNull()
    }

    // ---- low-level HTTP ----
    private fun emailOf(o: JSONObject?, fallback: String): String =
        o?.optJSONObject("user")?.optString("email")?.ifBlank { fallback } ?: fallback

    private fun authError(body: String): String {
        val o = runCatching { JSONObject(body) }.getOrNull()
        val msg = o?.optString("error_description")?.ifBlank { null }
            ?: o?.optString("msg")?.ifBlank { null }
            ?: o?.optString("error")?.ifBlank { null }
        return when {
            msg == null -> "تعذّر تسجيل الدخول."
            msg.contains("Invalid", true) || msg.contains("credentials", true) -> "الإيميل أو الباسورد غلط."
            else -> msg
        }
    }

    /** POST JSON; returns (success, bodyString) or null on transport failure. */
    private fun post(url: String, body: JSONObject, bearer: String?): Pair<Boolean, String>? {
        val req = Request.Builder().url(url)
            .header("apikey", anonKey)
            .header("Content-Type", "application/json")
            .apply { if (bearer != null) header("Authorization", "Bearer $bearer") }
            .post(body.toString().toRequestBody(jsonMedia))
            .build()
        return runCatching {
            http.newCall(req).execute().use { resp -> resp.isSuccessful to resp.body?.string().orEmpty() }
        }.getOrNull()
    }

    /** GET with the account JWT; null on any non-success or transport failure. */
    private fun get(url: String, access: String): String? {
        val req = Request.Builder().url(url)
            .header("apikey", anonKey)
            .header("Authorization", "Bearer $access")
            .get().build()
        return runCatching {
            http.newCall(req).execute().use { resp -> if (resp.isSuccessful) resp.body?.string().orEmpty() else null }
        }.getOrNull()
    }
}
