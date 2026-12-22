package com.controlme.agent.service

import android.app.Notification
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.IBinder
import androidx.core.app.NotificationCompat
import com.controlme.agent.ControlMeApp
import com.controlme.agent.MainActivity
import com.controlme.agent.data.Command
import com.controlme.agent.data.CommandAck
import com.controlme.agent.data.CommandStatus
import com.controlme.agent.data.SupabaseClient
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.time.Instant

/**
 * Foreground service: the command loop of the agent.
 *
 * Polls Supabase for Pending commands every 20 s (FCM wakes it sooner via
 * [FcmService]). For each command: mark Delivered -> Executing -> Success/Failed
 * and POST the ack back. Nothing is reported as done before the device
 * actually executed it.
 */
class CommandService : Service() {

    companion object {
        const val POLL_INTERVAL_MS = 20_000L
        /** Rules and the "online" stamp change rarely; asking for them on
         *  every poll tripled the number of server calls. The dashboard
         *  shows a device as online for 2 minutes after its last stamp. */
        const val SLOW_INTERVAL_MS = 75_000L
        private const val USAGE_ALERT_ID = 2
        fun start(context: Context) {
            val intent = Intent(context, CommandService::class.java)
            context.startForegroundService(intent)
        }
        /** Ask now instead of at the next turn (it used to be a broadcast
         *  nobody received). */
        fun triggerPoll(context: Context) {
            context.startForegroundService(Intent(context, CommandService::class.java).setAction(ACTION_TRIGGER_POLL))
        }
        const val ACTION_TRIGGER_POLL = "com.controlme.agent.TRIGGER_POLL"
    }

    private val scope = CoroutineScope(Dispatchers.IO + Job())
    @Volatile private var shownUsageOff = false
    private var lastRulesAt = 0L
    private var lastHeartbeatAt = 0L
    private var loopJob: Job? = null
    private var watchJob: Job? = null
    private lateinit var client: SupabaseClient
    private lateinit var executor: CommandExecutor
    private lateinit var prefs: android.content.SharedPreferences

    override fun onCreate() {
        super.onCreate()
        prefs = getSharedPreferences("controlme", Context.MODE_PRIVATE)
        // Option B: the device token (pasted once on the home screen,
        // Keystore-encrypted) is this device's only credential.
        client = SupabaseClient(
            deviceTokenProvider = { com.controlme.agent.data.DeviceTokenStore.load(this) },
            onAuth = { known -> if (prefs.getBoolean("token_rejected", false) == known) prefs.edit().putBoolean("token_rejected", !known).apply() }
        )
        executor = CommandExecutor(this)
        startForeground(1, notification())
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // onStartCommand fires on every start request (boot, FCM wake,
        // UI); without this guard each one spawns another poll loop and
        // the same command can execute several times in parallel.
        if (loopJob?.isActive != true) {
            loopJob = scope.launch {
                while (isActive) {
                    // One bad cycle (no network, bad reply) must never end
                    // the loop: an exception here used to crash the app.
                    runCatching { pollOnce() }
                    runCatching { showUsageState() }
                    delay(POLL_INTERVAL_MS)
                }
            }
        } else if (intent?.action == ACTION_TRIGGER_POLL) {
            scope.launch { lastRulesAt = 0L; lastHeartbeatAt = 0L; runCatching { pollOnce() } }
        }
        // Blocking without Accessibility (for phones that keep it off
        // because InstaPay / banking apps refuse to run with it on).
        if (watchJob?.isActive != true) {
            watchJob = scope.launch {
                while (isActive) {
                    runCatching { LightBlocker.tick(this@CommandService, executor) }
                    delay(if (LightBlocker.canRun(this@CommandService)) 1_000 else 5_000)
                }
            }
        }
        return START_STICKY
    }

    @Synchronized private fun pollOnce() {
        // The device token names this device server-side; without one
        // the agent is not linked yet and stays quiet (the home screen
        // asks for the token). Pasting it takes effect next cycle.
        if (!client.isConfigured) return
        // 1. App rules (backend is source of truth; the executor
        // persists them so enforcement survives offline periods).
        // A failed fetch (null) keeps the last synced rules; a
        // successful empty fetch replaces them.
        val now = android.os.SystemClock.elapsedRealtime()
        if (lastRulesAt == 0L || now - lastRulesAt >= SLOW_INTERVAL_MS) runCatching { client.fetchSync() }
            .getOrNull()?.let { sync ->
                lastRulesAt = now
                runCatching { executor.syncBackendRules(sync.rules) }
                sync.limits?.let { runCatching { executor.syncUsageLimits(it) } }
                sync.partner?.let { runCatching { executor.syncPartner(it) } }
                sync.alarms?.let { runCatching { Alarms.fromServer(this, org.json.JSONArray(it)) } }
                sync.deviceId?.let { if (prefs.getString("device_id", "") != it) prefs.edit().putString("device_id", it).apply() }
                if (sync.usageReset != 0L && sync.usageReset != UsageTracker.resetDone(this)) runCatching { UsageTracker.startFrom(this, sync.usageReset, sync.usageReset) }
                runCatching { sendApps() }
            }
        // 2. Actionable commands, oldest first.
        val commands = runCatching { client.fetchActionableCommands() }
            .getOrElse { emptyList() }
        for (cmd in commands) runCatching { execute(cmd) }
        // A command may have changed the rules: read them again next cycle.
        if (commands.isNotEmpty()) lastRulesAt = 0L
        // 3. FCM token upload (best-effort): command-engine can only
        // wake this device once devices.fcm_token holds the token
        // FcmService stored. Marked uploaded only when the PATCH
        // verifiably landed; under anon-only RLS it retries each cycle
        // and starts landing once device auth (A/B) is in place.
        val fcmToken = prefs.getString("fcm_token", null)
        if (fcmToken != null && prefs.getString("fcm_token_uploaded", null) != fcmToken) {
            val landed = runCatching { client.updateFcmToken(fcmToken) }
                .getOrDefault(false)
            if (landed) {
                prefs.edit().putString("fcm_token_uploaded", fcmToken).apply()
            }
        }
        // 4. Usage upload (every 5 min, only with Usage Access).
        runCatching { UsageUploader.run(this, client) }
        // 5. Heartbeat last, so last_seen_at reflects a completed cycle.
        if (lastHeartbeatAt != 0L && now - lastHeartbeatAt < SLOW_INTERVAL_MS) return
        val ok = runCatching { client.heartbeat() }.getOrDefault(false)
        if (ok) lastHeartbeatAt = now
        if (ok) prefs.edit().putLong("last_server_ok_at", System.currentTimeMillis()).apply()
    }

    /**
     * Say it out loud when screen time is not being counted. The phone
     * used to stay "connected" and simply never send a number, which
     * looked like zero use.
     */
    private fun showUsageState() {
        val off = client.isConfigured && !UsageTracker.hasAccess(this)
        if (off == shownUsageOff) return
        shownUsageOff = off
        val nm = getSystemService(android.app.NotificationManager::class.java)
        if (off) nm.notify(USAGE_ALERT_ID, usageOffNotification()) else nm.cancel(USAGE_ALERT_ID)
    }

    private fun usageOffNotification(): Notification {
        val pi = PendingIntent.getActivity(
            this, 1, Intent(this, MainActivity::class.java).putExtra(MainActivity.EXTRA_FIX_USAGE, true)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        return NotificationCompat.Builder(this, ControlMeApp.ALERTS_ID)
            .setContentTitle("حساب الاستخدام واقف")
            .setContentText("دوس هنا وفعّل «بيانات الاستخدام».")
            .setSmallIcon(android.R.drawable.ic_dialog_alert)
            .setContentIntent(pi)
            .setAutoCancel(true)
            .build()
    }

    /** The program names, only when they changed. */
    private fun sendApps() {
        val apps = executor.installedApps().take(500)
        val hash = apps.joinToString("|") { it.packageName + it.label }.hashCode().toString()
        if (prefs.getString("apps_hash", "") == hash) return
        if (client.uploadApps(apps)) prefs.edit().putString("apps_hash", hash).apply()
    }

    private fun execute(cmd: Command) {
        // Protocol: an expired command must not be executed.
        val expired = cmd.expiresAt?.let {
            runCatching { Instant.parse(it).isBefore(Instant.now()) }.getOrDefault(false)
        } ?: false
        // Protocol: the command id is the idempotency key. If the terminal
        // ack never landed, the row stays actionable and is polled again;
        // re-ack the stored outcome (status AND result/error — re-acking
        // the bare status would lose e.g. the GET_INSTALLED_APPS list)
        // instead of executing a second time. Checked before expiry: the
        // command executed in time, so a since-passed expires_at must not
        // rewrite its real outcome as expired.
        val prior = prefs.getString("cmd_outcome:${cmd.id}", null)
        if (prior != null) {
            val reAcked = runCatching { client.ackCommand(cmd.id, decodeOutcome(prior)) }
                .getOrDefault(false)
            if (reAcked) prefs.edit().remove("cmd_outcome:${cmd.id}").apply()
            return
        }
        if (expired) {
            runCatching {
                client.ackCommand(cmd.id, CommandAck(
                    CommandStatus.Expired.wire,
                    error = "Command expired before execution."))
            }
            return
        }
        if (cmd.status == CommandStatus.Pending.wire) {
            // Do not execute a command whose Delivered ack did not land:
            // the backend would keep it pending and every poll would
            // execute it again, unreported. Next poll retries cleanly.
            // A delivered/executing row here means a previous run stopped
            // before finishing and stored no outcome, so run it now.
            val delivered = runCatching {
                client.ackCommand(cmd.id, CommandAck(CommandStatus.Delivered.wire))
            }.getOrDefault(false)
            if (!delivered) return
        }
        runCatching { client.ackCommand(cmd.id, CommandAck(CommandStatus.Executing.wire)) }
        val result = runCatching { executor.execute(cmd) }
        val ack = result.fold(
            onSuccess = { CommandAck(CommandStatus.Success.wire, result = it) },
            onFailure = { CommandAck(CommandStatus.Failed.wire, error = it.message) }
        )
        // Record the outcome before acking, so a crash or a failed ack
        // cannot cause a re-execution on the next poll.
        prefs.edit().putString("cmd_outcome:${cmd.id}", encodeOutcome(ack)).apply()
        // Local transparency log: the device owner can see everything
        // that was asked of this device (home screen "السجل" tab).
        appendCmdLog(cmd.type, result.isSuccess, ack.error)
        val acked = runCatching { client.ackCommand(cmd.id, ack) }.getOrDefault(false)
        if (acked) prefs.edit().remove("cmd_outcome:${cmd.id}").apply()
    }

    private fun appendCmdLog(type: String, ok: Boolean, error: String?) {
        runCatching {
            val arr = org.json.JSONArray(prefs.getString("cmd_log", "[]"))
            arr.put(JSONObject().apply {
                put("type", type)
                put("time", System.currentTimeMillis())
                put("ok", ok)
                error?.let { put("error", it) }
            })
            while (arr.length() > 50) arr.remove(0)
            prefs.edit().putString("cmd_log", arr.toString()).apply()
        }
    }

    /** Stored outcome: the full ack as JSON, so a re-ack carries the
     * original result/error, not just the status. */
    private fun encodeOutcome(ack: CommandAck): String = JSONObject().apply {
        put("status", ack.status)
        ack.result?.let { put("result", it) }
        ack.error?.let { put("error", it) }
    }.toString()

    private fun decodeOutcome(stored: String): CommandAck {
        // Older builds stored the bare status string; accept both.
        if (!stored.startsWith("{")) return CommandAck(stored)
        val obj = JSONObject(stored)
        return CommandAck(
            status = obj.optString("status", CommandStatus.Failed.wire),
            result = if (obj.has("result")) obj.optString("result") else null,
            error = if (obj.has("error")) obj.optString("error") else null
        )
    }

    private fun notification(): Notification {
        val pi = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE
        )
        return NotificationCompat.Builder(this, ControlMeApp.CHANNEL_ID)
            .setContentTitle("محاميحو")
            .setContentText("شغال وبيحسب استخدامك")
            .setSmallIcon(android.R.drawable.ic_lock_lock)
            .setContentIntent(pi)
            .setOngoing(true)
            .build()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        scope.coroutineContext[Job]?.cancel()
        super.onDestroy()
    }
}
