package com.controlme.agent

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.os.Build

class ControlMeApp : Application() {
    companion object {
        const val ALERTS_ID = "controlme_alerts"
        const val CHANNEL_ID = "controlme_commands"
    }

    override fun onCreate() {
        super.onCreate()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "حالة التطبيق",
                NotificationManager.IMPORTANCE_LOW
            ).apply { description = "بيوضح إن التطبيق شغال، وإمتى الشاشة بتتشارك." }
            val alerts = NotificationChannel(
                ALERTS_ID, "تنبيهات مهمة", NotificationManager.IMPORTANCE_DEFAULT
            ).apply { description = "لو حساب الاستخدام وقف." }
            getSystemService(NotificationManager::class.java).apply {
                createNotificationChannel(channel)
                createNotificationChannel(alerts)
            }
        }
        // Brings the background service back if the system kills it.
        runCatching { com.controlme.agent.service.KeepAliveWorker.schedule(this) }
    }
}
