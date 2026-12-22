package com.controlme.agent.service

import android.app.Notification
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.VibrationEffect
import android.os.Vibrator
import android.provider.Settings
import androidx.core.app.NotificationCompat
import com.controlme.agent.ControlMeApp
import com.controlme.agent.ui.AlarmActivity
import org.json.JSONObject

/** The sound of a ringing alarm. Keeps ringing, and keeps bringing the alarm
 *  screen back, until the task on it is done. */
class AlarmService : Service() {
    companion object {
        @Volatile var current: JSONObject? = null; private set
        @Volatile var snoozes = 0; private set
        @Volatile var test = false; private set
        /** Nobody answered for this long: give up, do not drain the battery. */
        private const val MAX_MS = 30 * 60_000L

        fun stop(c: Context, byHand: Boolean = true) { current?.let { if (!test) { Alarms.stopped(c, it); if (byHand) runCatching { UsageTracker.alarmStopped(c) } } }; end(c) }
        fun snooze(c: Context) { current?.let { Alarms.snooze(c, it, snoozes - 1) }; end(c) }
        private fun end(c: Context) { current = null; c.stopService(Intent(c, AlarmService::class.java)) }
    }

    private var player: MediaPlayer? = null
    private var wake: PowerManager.WakeLock? = null
    private var oldVolume = -1
    private val handler = Handler(Looper.getMainLooper())
    private val audio by lazy { getSystemService(AudioManager::class.java) }
    private val vibrator by lazy { @Suppress("DEPRECATION") getSystemService(Vibrator::class.java) }
    private var volume = 0.3f
    private val tick = object : Runnable {
        override fun run() {
            volume = (volume + 0.05f).coerceAtMost(1f)
            runCatching { player?.setVolume(volume, volume) }
            // Turning the sound down is not a way out either.
            runCatching { val v = loud(); if (audio.getStreamVolume(AudioManager.STREAM_ALARM) < v) audio.setStreamVolume(AudioManager.STREAM_ALARM, v, 0) }
            if (!AlarmActivity.visible && Settings.canDrawOverlays(this@AlarmService)) show()
            handler.postDelayed(this, 2_500L)
        }
    }

    private fun loud() = (audio.getStreamMaxVolume(AudioManager.STREAM_ALARM) * 0.8f).toInt().coerceAtLeast(1)

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val a = intent?.getStringExtra("alarm")?.let { runCatching { JSONObject(it) }.getOrNull() }
        if (a == null) { stopSelf(); return START_NOT_STICKY }
        val fresh = current == null
        // A second alarm in the same minute: one task is enough for both.
        if (!fresh) { if (!intent.getBooleanExtra("test", false)) Alarms.stopped(this, a); return START_REDELIVER_INTENT }
        current = a; snoozes = intent.getIntExtra("snoozes", 0); test = intent.getBooleanExtra("test", false)
        if (Build.VERSION.SDK_INT >= 29) startForeground(9, notification(a), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        else startForeground(9, notification(a))
        wake = getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "mahameho:alarm").apply { acquire(MAX_MS + 60_000L) }
        play(); show()
        handler.postDelayed(tick, 2_500L)
        handler.postDelayed({ stop(this, false) }, MAX_MS)
        return START_REDELIVER_INTENT
    }

    private fun play() {
        runCatching { oldVolume = audio.getStreamVolume(AudioManager.STREAM_ALARM); audio.setStreamVolume(AudioManager.STREAM_ALARM, loud(), 0) }
        val attrs = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()
        for (type in listOf(RingtoneManager.TYPE_ALARM, RingtoneManager.TYPE_RINGTONE, RingtoneManager.TYPE_NOTIFICATION)) {
            val uri = RingtoneManager.getActualDefaultRingtoneUri(this, type) ?: RingtoneManager.getDefaultUri(type) ?: continue
            val p = MediaPlayer()
            val ok = runCatching {
                p.setAudioAttributes(attrs); p.setDataSource(this, uri); p.isLooping = true
                p.prepare(); p.setVolume(volume, volume); p.start()
            }.isSuccess
            if (ok) { player = p; break } else runCatching { p.release() }
        }
        runCatching { vibrator?.vibrate(VibrationEffect.createWaveform(longArrayOf(0, 600, 500), 0), attrs) }
    }

    private fun screen() = Intent(this, AlarmActivity::class.java)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_NO_USER_ACTION)

    private fun show() { runCatching { startActivity(screen()) } }

    private fun notification(a: JSONObject): Notification {
        val pi = PendingIntent.getActivity(this, 9, screen(), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val h = a.optInt("hour"); val label = a.optString("label")
        return NotificationCompat.Builder(this, ControlMeApp.ALARM_ID)
            .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
            .setContentTitle("المنبّه بيرن" + if (label.isBlank()) "" else ": $label")
            .setContentText("%d:%02d %s. دوس هنا عشان توقفه.".format(java.util.Locale.US, if (h % 12 == 0) 12 else h % 12, a.optInt("minute"), if (h < 12) "ص" else "م"))
            .setCategory(NotificationCompat.CATEGORY_ALARM).setPriority(NotificationCompat.PRIORITY_MAX)
            .setContentIntent(pi).setFullScreenIntent(pi, true).setOngoing(true).build()
    }

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        runCatching { player?.stop() }; runCatching { player?.release() }; player = null
        runCatching { vibrator?.cancel() }
        if (oldVolume >= 0) runCatching { audio.setStreamVolume(AudioManager.STREAM_ALARM, oldVolume, 0) }
        runCatching { wake?.takeIf { it.isHeld }?.release() }
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
