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
 * Polls Supabase for Pending commands every 15 s (FCM wakes it sooner via
 * [FcmService]). For each command: mark Delivered -> Executing -> Success/Failed
 * and POST the ack back. Nothing is reported as done before the device
 * actually executed it.
 */
class CommandService : Service() {

    companion object {
        const val POLL_INTERVAL_MS = 15_000L
        fun start(context: Context) {
            val intent = Intent(context, CommandService::class.java)
            context.startForegroundService(intent)
        }
        fun triggerPoll(context: Context) {
            context.sendBroadcast(Intent(ACTION_TRIGGER_POLL))
        }
        const val ACTION_TRIGGER_POLL = "com.controlme.agent.TRIGGER_POLL"
    }

    private val scope = CoroutineScope(Dispatchers.IO + Job())
    @Volatile private var shownSharing = false
    private var loopJob: Job? = null
    private var frameJob: Job? = null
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
            deviceTokenProvider = { com.controlme.agent.data.DeviceTokenStore.load(this) }
        )
        executor = CommandExecutor(this)
        startForeground(1, notification(false))
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // onStartCommand fires on every start request (boot, FCM wake,
        // UI); without this guard each one spawns another poll loop and
        // the same command can execute several times in parallel.
        if (loopJob?.isActive != true) {
            loopJob = scope.launch {
                while (isActive) {
                    pollOnce()
                    // While the screen is shared, poll fast so REMOTE_INPUT
                    // taps land in ~1s instead of waiting out the 15s cycle.
                    delay(if (prefs.getBoolean("screen_sharing", false)) 1_000 else POLL_INTERVAL_MS)
                }
            }
        }
        if (frameJob?.isActive != true) {
            frameJob = scope.launch {
                while (isActive) {
                    val sharing = prefs.getBoolean("screen_sharing", false) &&
                        prefs.getBoolean("screen_share_consent", false)
                    // Transparency: while the screen is shared, the
                    // ongoing notification says so (and taps open the
                    // app, where sharing can be stopped at once).
                    if (sharing != shownSharing) {
                        shownSharing = sharing
                        runCatching {
                            getSystemService(android.app.NotificationManager::class.java)
                                .notify(1, notification(sharing))
                        }
                    }
                    if (sharing) {
                        val since = prefs.getLong("screen_sharing_since", 0L)
                        if (System.currentTimeMillis() - since > 10 * 60_000L) {
                            prefs.edit().putBoolean("screen_sharing", false).apply()
                        } else {
                            captureAndUploadFrame()
                        }
                        delay(1_000)
                    } else {
                        delay(3_000)
                    }
                }
            }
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

    private fun pollOnce() {
        // The device token names this device server-side; without one
        // the agent is not linked yet and stays quiet (the home screen
        // asks for the token). Pasting it takes effect next cycle.
        if (!client.isConfigured) return
        // 1. App rules (backend is source of truth; the executor
        // persists them so enforcement survives offline periods).
        // A failed fetch (null) keeps the last synced rules; a
        // successful empty fetch replaces them.
        runCatching { client.fetchRulesAndLimits() }
            .getOrNull()?.let { (rules, limits) ->
                runCatching { executor.syncBackendRules(rules) }
                runCatching { executor.syncUsageLimits(limits) }
            }
        // 2. Actionable commands, oldest first.
        val commands = runCatching { client.fetchActionableCommands() }
            .getOrElse { emptyList() }
        for (cmd in commands) execute(cmd)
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
        // 4. Screen-share consent sync: the engine refuses
        // START_SCREEN_SHARE until the device records consent
        // server-side, so mirror the in-app switch whenever it differs
        // from the last value the server confirmed.
        val consent = prefs.getBoolean("screen_share_consent", false)
        // Remote control is a second, separate consent (default off) and is
        // only meaningful while screen sharing is allowed.
        val remoteInput = consent && prefs.getBoolean("screen_remote_input", false)
        val syncedState = "$consent|$remoteInput"
        if (prefs.getString("screen_consent_synced_state", null) != syncedState) {
            val landed = runCatching { client.setScreenConsent(consent, remoteInput) }.getOrDefault(false)
            if (landed) prefs.edit().putString("screen_consent_synced_state", syncedState).apply()
        }
        // 5. One-shot screenshot only. Continuous screen-share frames are
        // uploaded by the dedicated frameJob (1 s cadence, 10-min cap)
        // started in onStartCommand; capturing here too would double
        // every upload (poll loop + frame loop both firing while
        // sharing), so this path is limited to the single-screenshot
        // request. (T1 from the 2.0 audit.)
        val once = prefs.getBoolean("screenshot_once", false)
        if (once && consent) {
            captureAndUploadFrame()
            prefs.edit().putBoolean("screenshot_once", false).apply()
        }
        // 5b. Usage upload (every 5 min, only with Usage Access). The
        // "uploaded at" time is stored only after the engine confirmed,
        // so the in-app screen never claims a send that did not land.
        val sinceUsage = System.currentTimeMillis() - prefs.getLong("usage_upload_attempt_at", 0L)
        if (sinceUsage > 5 * 60_000L && UsageTracker.hasAccess(this)) {
            prefs.edit().putLong("usage_upload_attempt_at", System.currentTimeMillis()).apply()
            val apps = UsageTracker.todayApps(this, forceFresh = true)
            val snap = UsageTracker.snapshot(this)
            val blocked = UsageTracker.blockedToday(this)
            val landed = runCatching { client.uploadUsage(UsageTracker.todayString(), apps, snap, blocked) }
                .getOrDefault(false)
            if (landed) {
                prefs.edit().putLong("usage_uploaded_at", System.currentTimeMillis()).apply()
                // Upload each app's real icon once per install (cosmetic; the
                // dashboard/Windows analytics show it instead of a letter).
                runCatching {
                    val sent = prefs.getStringSet("icons_uploaded", emptySet())!!.toMutableSet()
                    val todo = apps.map { it.pkg }.distinct().filter { it !in sent }.take(40)
                    if (todo.isNotEmpty()) {
                        val payload = todo.mapNotNull { pkg -> AppIcons.pngFor(this, pkg)?.let { pkg to it } }
                        if (payload.isNotEmpty() && client.uploadIcons(payload)) {
                            payload.forEach { sent.add(it.first) }
                            prefs.edit().putStringSet("icons_uploaded", sent).apply()
                        }
                    }
                }
            }
            // Finish the previous days: today's last upload happens
            // minutes before midnight (or not at all when the phone was
            // off), so send each of the last 2 days once more after it
            // ended, with its final numbers. The server accepts up to
            // 3 days back.
            val finished = prefs.getStringSet("usage_final_days", emptySet())!!.toMutableSet()
            var changed = false
            for (daysAgo in 1..2) {
                val day = UsageTracker.dayString(daysAgo)
                if (day in finished) continue
                val past = UsageTracker.snapshotFor(this, daysAgo)
                val ok = runCatching {
                    client.uploadUsage(day, UsageTracker.appsOf(this, past), past, UsageTracker.blockedOn(this, day))
                }.getOrDefault(false)
                if (ok) { finished.add(day); changed = true }
            }
            if (changed) {
                // remember only the last week of finished days
                val keep = (0..7).map { UsageTracker.dayString(it) }.toSet()
                prefs.edit().putStringSet("usage_final_days", finished.filter { it in keep }.toSet()).apply()
            }
        }
        // 6. Heartbeat last, so last_seen_at reflects a completed cycle.
        val ok = runCatching { client.heartbeat() }.getOrDefault(false)
        if (ok) prefs.edit().putLong("last_server_ok_at", System.currentTimeMillis()).apply()
    }

    private fun captureAndUploadFrame() {
        val service = AppBlocker.instance ?: return
        service.captureJpeg { jpeg ->
            if (jpeg != null) {
                scope.launch(Dispatchers.IO) {
                    runCatching { client.uploadScreenFrame(jpeg) }
                }
            }
        }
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
            client.ackCommand(cmd.id, CommandAck(
                CommandStatus.Expired.wire,
                error = "Command expired before execution."))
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
        client.ackCommand(cmd.id, CommandAck(CommandStatus.Executing.wire))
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

    private fun notification(sharing: Boolean): Notification {
        val pi = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE
        )
        return NotificationCompat.Builder(this, ControlMeApp.CHANNEL_ID)
            .setContentTitle(if (sharing) "الشاشة بتتشارك دلوقتي" else com.controlme.agent.ui.APP_NAME)
            .setContentText(
                if (sharing) "المتحكم شايف شاشتك. دوس هنا عشان توقفها."
                else "شغال — القواعد والأوامر بتوصل تلقائيًا."
            )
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
