package com.controlme.agent.service

import android.content.Context
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.Worker
import androidx.work.WorkerParameters
import com.controlme.agent.data.DeviceTokenStore
import com.controlme.agent.data.SupabaseClient
import java.util.concurrent.TimeUnit

/**
 * Safety net for phones that kill background services (Xiaomi, Oppo, …).
 * About every 15 minutes the system runs this: it restarts
 * [CommandService] if allowed, and sends the screen time itself in case
 * the restart was refused.
 */
class KeepAliveWorker(context: Context, params: WorkerParameters) : Worker(context, params) {

    override fun doWork(): Result {
        val ctx = applicationContext
        if (!DeviceTokenStore.hasToken(ctx)) return Result.success()
        // Android 12+ may refuse a start from the background unless the
        // user allowed background running; the upload below still works.
        // The usual service may be refused; the reminders still come.
        if (runCatching { CommandService.start(ctx) }.isFailure) runCatching { Daily.tick(ctx) }
        val client = SupabaseClient(deviceTokenProvider = { DeviceTokenStore.load(ctx) })
        runCatching { UsageUploader.run(ctx, client) }
        return Result.success()
    }

    companion object {
        fun schedule(context: Context) {
            val work = PeriodicWorkRequestBuilder<KeepAliveWorker>(15, TimeUnit.MINUTES).build()
            androidx.work.WorkManager.getInstance(context)
                .enqueueUniquePeriodicWork("keep_alive", ExistingPeriodicWorkPolicy.KEEP, work)
        }
    }
}
