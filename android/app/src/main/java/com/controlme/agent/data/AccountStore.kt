package com.controlme.agent.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Stores the OPTIONAL Mahameho account session (owner login) for the
 * person using this phone to see their own productivity data.
 *
 * Deliberately kept in a SEPARATE Keystore key and SEPARATE prefs file
 * ("mahameho_account_secure") from the device agent's token
 * (DeviceTokenStore / "controlme_secure"). The two credentials never
 * mix:
 *  - Signing in here grants NO device-control: the account session only
 *    reaches the owner's own rows (tasks/exercises) through PostgREST
 *    under RLS, never the command-engine.
 *  - Signing out here calls [clear] and touches ONLY this file, so the
 *    device pairing and its token stay exactly as they were.
 *
 * The refresh token is sensitive (it mints new access tokens), so the
 * whole session blob is AES-GCM encrypted with a Keystore key that never
 * leaves the device, the same hardening the device token gets.
 */
object AccountStore {

    private const val PREFS = "mahameho_account_secure"
    private const val KEY_BLOB = "account_session_enc"
    private const val KEY_ALIAS = "mahameho_account_key"

    data class Session(val accessToken: String, val refreshToken: String, val email: String)

    fun isSignedIn(context: Context): Boolean = load(context) != null

    fun load(context: Context): Session? {
        val stored = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getString(KEY_BLOB, null) ?: return null
        return runCatching {
            val parts = stored.split(":")
            val iv = Base64.decode(parts[0], Base64.NO_WRAP)
            val cipherText = Base64.decode(parts[1], Base64.NO_WRAP)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(128, iv))
            val o = JSONObject(String(cipher.doFinal(cipherText), Charsets.UTF_8))
            val access = o.optString("access"); val refresh = o.optString("refresh"); val email = o.optString("email")
            if (access.isBlank() || refresh.isBlank()) null
            else Session(access, refresh, email)
        }.getOrNull()
    }

    fun save(context: Context, session: Session) {
        val blob = JSONObject()
            .put("access", session.accessToken)
            .put("refresh", session.refreshToken)
            .put("email", session.email)
            .toString()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, secretKey())
        val cipherText = cipher.doFinal(blob.toByteArray(Charsets.UTF_8))
        val stored = Base64.encodeToString(cipher.iv, Base64.NO_WRAP) + ":" +
            Base64.encodeToString(cipherText, Base64.NO_WRAP)
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit().putString(KEY_BLOB, stored).apply()
    }

    /** Sign-out: clears ONLY the account file. Never touches the device token. */
    fun clear(context: Context) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit().remove(KEY_BLOB).apply()
    }

    private fun secretKey(): SecretKey {
        val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (keyStore.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build()
        )
        return generator.generateKey()
    }
}
