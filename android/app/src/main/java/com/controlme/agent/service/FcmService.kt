package com.controlme.agent.service

import android.content.Context
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

/**
 * FCM wake-up: a new command on the backend triggers a push so the agent
 * polls immediately instead of waiting for the next 15 s cycle.
 * The message itself carries no command payload — the agent always fetches
 * commands from Supabase (authenticated, RLS-protected) after waking.
 */
class FcmService : FirebaseMessagingService() {

    override fun onMessageReceived(message: RemoteMessage) {
        if (message.data["type"] == "command") {
            CommandService.start(this)
            CommandService.triggerPoll(this)
        }
    }

    override fun onNewToken(token: String) {
        // TODO: send the token to Supabase (devices.fcm_token) so the backend
        // can target this device. Requires an authenticated session.
        getSharedPreferences("controlme", Context.MODE_PRIVATE)
            .edit().putString("fcm_token", token).apply()
    }
}
