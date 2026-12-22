package com.controlme.agent.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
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

    /** The session exactly as the screens wrote it (JSON), or null. */
    fun load(context: Context): String? {
        val stored = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_BLOB, null) ?: return null
        return runCatching {
            val parts = stored.split(":")
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)))
            String(cipher.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)), Charsets.UTF_8)
        }.getOrNull()
    }

    /** Blank = signed out: clears only this file, never the device link. */
    fun save(context: Context, session: String) {
        val e = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
        if (session.isBlank()) { e.remove(KEY_BLOB).commit(); return }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, secretKey())
        val body = cipher.doFinal(session.toByteArray(Charsets.UTF_8))
        e.putString(KEY_BLOB, Base64.encodeToString(cipher.iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(body, Base64.NO_WRAP)).commit()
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
