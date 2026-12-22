package com.controlme.agent.receiver

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.controlme.agent.service.CommandService

/** Restart the command loop after a reboot or an app update (user must
 *  have linked the device). */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED ||
            intent.action == Intent.ACTION_MY_PACKAGE_REPLACED
        ) {
            val linked = com.controlme.agent.data.DeviceTokenStore.hasToken(context)
            if (linked) runCatching { CommandService.start(context) }
        }
    }
}
