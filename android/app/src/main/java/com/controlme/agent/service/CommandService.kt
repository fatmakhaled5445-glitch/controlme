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
    private lateinit var client: SupabaseClient
    private lateinit var executor: CommandExecutor
    private lateinit var prefs: android.content.SharedPreferences

    override fun onCreate() {
        super.onCreate()
        prefs = getSharedPreferences("controlme", Context.MODE_PRIVATE)
        // TODO: replace with a real token store (EncryptedSharedPreferences)
        // populated by the Supabase Auth sign-in flow.
        client = SupabaseClient(accessTokenProvider = { prefs.getString("access_token", null) })
        executor = CommandExecutor(this)
        startForeground(1, notification("ControlMe agent is running"))
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        scope.launch {
            while (isActive) {
                pollOnce()
                delay(POLL_INTERVAL_MS)
            }
        }
        return START_STICKY
    }

    private fun pollOnce() {
        val deviceId = prefs.getString("device_id", null) ?: return
        if (!client.isConfigured) return
        runCatching { client.heartbeat(deviceId) }
        val commands = runCatching { client.fetchPendingCommands(deviceId) }
            .getOrElse { emptyList() }
        for (cmd in commands) execute(cmd)
    }

    private fun execute(cmd: Command) {
        client.ackCommand(cmd.id, CommandAck(CommandStatus.Delivered.name))
        client.ackCommand(cmd.id, CommandAck(CommandStatus.Executing.name))
        val result = runCatching { executor.execute(cmd) }
        val ack = result.fold(
            onSuccess = { CommandAck(CommandStatus.Success.name, result = it) },
            onFailure = { CommandAck(CommandStatus.Failed.name, error = it.message) }
        )
        client.ackCommand(cmd.id, ack)
    }

    private fun notification(text: String): Notification {
        val pi = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE
        )
        return NotificationCompat.Builder(this, ControlMeApp.CHANNEL_ID)
            .setContentTitle("ControlMe")
            .setContentText(text)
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
