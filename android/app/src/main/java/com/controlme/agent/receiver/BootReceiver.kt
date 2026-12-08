package com.controlme.agent.receiver

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.controlme.agent.service.CommandService

/** Restart the command loop after reboot (user must have linked the device). */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED) {
            val linked = context.getSharedPreferences("controlme", Context.MODE_PRIVATE)
                .contains("device_id")
            if (linked) CommandService.start(context)
        }
    }
}
