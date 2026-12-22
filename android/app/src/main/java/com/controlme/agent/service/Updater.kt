package com.controlme.agent.service

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.provider.Settings
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.security.MessageDigest

/**
 * Updates the app from its own GitHub release: downloads, compares the file
 * with the fingerprint GitHub publishes for it, and hands it to Android.
 * Android itself refuses a file that is not signed with the app's own key.
 */
object Updater {
    private const val FROM = "https://github.com/fatmakhaled5445-glitch/controlme/releases/download/"
    @Volatile private var busy = false
    @Volatile var result: ((String) -> Unit)? = null

    /** Returns "", or what went wrong: "permission", "network", "file", "busy". Runs off the main thread. */
    fun run(c: Context, url: String, sha: String, progress: (Int) -> Unit): String {
        if (!url.startsWith(FROM) || !url.endsWith(".apk") || !Regex("[0-9a-f]{64}").matches(sha)) return "file"
        if (AlarmService.current != null) return "busy"
        if (!c.packageManager.canRequestPackageInstalls()) {
            c.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${c.packageName}")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); return "permission"
        }
        synchronized(this) { if (busy) return "busy"; busy = true }
        try {
            val file = File(c.cacheDir, "update.apk"); val md = MessageDigest.getInstance("SHA-256")
            val ok = runCatching {
                OkHttpClient().newCall(Request.Builder().url(url).build()).execute().use { r ->
                    if (!r.isSuccessful) return "network"; val body = r.body ?: return "network"; val size = body.contentLength().coerceAtLeast(1); var got = 0L; var told = -1
                    body.byteStream().use { i -> file.outputStream().use { o -> val buf = ByteArray(65536); while (true) { val n = i.read(buf); if (n < 0) break; o.write(buf, 0, n); md.update(buf, 0, n); got += n; val p = (got * 100 / size).toInt(); if (p >= told + 5) { told = p; progress(p.coerceAtMost(100)) } } } }
                }
            }.isSuccess
            if (!ok) return "network"
            if (md.digest().joinToString("") { "%02x".format(it) } != sha) { file.delete(); return "file" }
            val pi = c.packageManager.packageInstaller
            val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply { setAppPackageName(c.packageName); if (Build.VERSION.SDK_INT >= 31) setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED) }
            val id = pi.createSession(params)
            pi.openSession(id).use { s ->
                s.openWrite("app", 0, file.length()).use { o -> file.inputStream().use { it.copyTo(o) }; s.fsync(o) }
                s.commit(PendingIntent.getBroadcast(c, id, Intent(c, UpdateReceiver::class.java), PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)).intentSender)
            }
            file.delete(); return ""
        } finally { busy = false }
    }
}

class UpdateReceiver : BroadcastReceiver() {
    override fun onReceive(c: Context, i: Intent) {
        when (i.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> @Suppress("DEPRECATION") i.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)?.let { c.startActivity(it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); Updater.result?.invoke("asked") }
            PackageInstaller.STATUS_SUCCESS -> Updater.result?.invoke("done")
            PackageInstaller.STATUS_FAILURE_ABORTED -> Updater.result?.invoke("cancelled")
            else -> Updater.result?.invoke("failed")
        }
    }
}
