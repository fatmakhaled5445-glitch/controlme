package com.controlme.agent

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.os.Build

class ControlMeApp : Application() {
    companion object {
        const val ALARM_ID = "mahameho_alarm"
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
            ).apply { description = "بيوضح إن التطبيق شغال." }
            val alerts = NotificationChannel(
                ALERTS_ID, "تنبيهات مهمة", NotificationManager.IMPORTANCE_DEFAULT
            ).apply { description = "لو حساب الاستخدام وقف." }
            // Silent itself: the alarm plays its own sound, loud and looping.
            val alarm = NotificationChannel(ALARM_ID, "المنبّه", NotificationManager.IMPORTANCE_HIGH).apply {
                setSound(null, null); lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC; setBypassDnd(true)
            }
            getSystemService(NotificationManager::class.java).apply {
                createNotificationChannel(alarm)
                createNotificationChannel(channel)
                createNotificationChannel(alerts)
            }
        }
        // Brings the background service back if the system kills it.
        runCatching { com.controlme.agent.service.KeepAliveWorker.schedule(this) }
    }
}
