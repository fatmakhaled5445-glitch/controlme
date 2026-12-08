package com.controlme.agent

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.os.Build

class ControlMeApp : Application() {
    companion object {
        const val CHANNEL_ID = "controlme_commands"
    }

    override fun onCreate() {
        super.onCreate()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "ControlMe commands",
                NotificationManager.IMPORTANCE_LOW
            ).apply { description = "Shows that the ControlMe agent is running and executing commands." }
            getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }
    }
}
