package com.controlme.agent

import android.app.AppOpsManager
import android.app.admin.DevicePolicyManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.Process
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.controlme.agent.data.AppInfo
import com.controlme.agent.service.CommandExecutor
import com.controlme.agent.service.CommandService

/**
 * Agent home screen (managed device).
 *
 * Shows: link status, device status, installed apps + block state, and the
 * explicit on-device consent toggles (screen sharing). The agent never
 * shares the screen or blocks apps silently: blocking requires the
 * Accessibility service + Usage Access the user grants here, and screen
 * sharing requires the consent switch below.
 */
class MainActivity : ComponentActivity() {

    private lateinit var executor: CommandExecutor

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        executor = CommandExecutor(this)
        setContent { AgentScreen() }
    }

    @Composable
    private fun AgentScreen() {
        val prefs = getSharedPreferences("controlme", Context.MODE_PRIVATE)
        var linked by remember {
            mutableStateOf(com.controlme.agent.data.DeviceTokenStore.hasToken(this@MainActivity))
        }
        var tokenInput by remember { mutableStateOf("") }
        var apps by remember { mutableStateOf<List<AppInfo>>(emptyList()) }
        var consent by remember {
            mutableStateOf(prefs.getBoolean("screen_share_consent", false))
        }
        var usageAccess by remember { mutableStateOf(hasUsageAccess()) }
        var deviceAdmin by remember {
            mutableStateOf(
                com.controlme.agent.receiver.DeviceAdminReceiver.isActive(this@MainActivity)
            )
        }

        MaterialTheme {
            Column(
                modifier = Modifier.fillMaxSize().padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                Text("ControlMe — Device Agent", style = MaterialTheme.typography.headlineSmall)
                Card(Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(16.dp)) {
                        Text("Device: ${Build.MANUFACTURER} ${Build.MODEL} (Android ${Build.VERSION.RELEASE})")
                        Text("Status: ${if (linked) "Linked (device token saved)" else "Not linked"}")
                        Text("Usage access: ${if (usageAccess) "granted" else "NOT granted"}")
                        Text("Device Admin (device lock): ${if (deviceAdmin) "enabled" else "NOT enabled"}")
                        Text("Screen-share consent: ${if (consent) "allowed" else "off"}")
                    }
                }
                if (!linked) {
                    Text("Link this device: in the ControlMe Dashboard open this " +
                        "device's card, create a device token, then paste it here. " +
                        "The token is stored encrypted on this device only.")
                    androidx.compose.material3.OutlinedTextField(
                        value = tokenInput,
                        onValueChange = { tokenInput = it },
                        label = { Text("Device token (cm_live_…)") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    Button(onClick = {
                        val token = tokenInput.trim()
                        if (token.startsWith("cm_live_")) {
                            com.controlme.agent.data.DeviceTokenStore
                                .save(this@MainActivity, token)
                            tokenInput = ""
                            linked = true
                            CommandService.start(this@MainActivity)
                        }
                    }) {
                        Text("Save token & link device")
                    }
                } else {
                    Button(onClick = { CommandService.start(this@MainActivity) }) {
                        Text("Start agent service")
                    }
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("Allow screen sharing (consent)", Modifier.weight(1f))
                    Switch(
                        checked = consent,
                        onCheckedChange = {
                            consent = it
                            prefs.edit().putBoolean("screen_share_consent", it).apply()
                        }
                    )
                }
                if (!usageAccess) {
                    OutlinedButton(onClick = {
                        startActivity(Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS))
                    }) { Text("Grant Usage Access") }
                }
                OutlinedButton(onClick = {
                    startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
                }) { Text("Enable ControlMe in Accessibility (app blocking)") }
                if (!deviceAdmin) {
                    OutlinedButton(onClick = {
                        startActivity(
                            Intent(DevicePolicyManager.ACTION_ADD_DEVICE_ADMIN).apply {
                                putExtra(
                                    DevicePolicyManager.EXTRA_DEVICE_ADMIN,
                                    com.controlme.agent.receiver.DeviceAdminReceiver
                                        .component(this@MainActivity)
                                )
                                putExtra(
                                    DevicePolicyManager.EXTRA_ADD_EXPLANATION,
                                    "ControlMe uses Device Admin only to lock this " +
                                        "device's screen on a LOCK_DEVICE command. " +
                                        "You can revoke it any time in Settings."
                                )
                            }
                        )
                    }) { Text("Enable Device Admin (remote device lock)") }
                }
                Button(onClick = {
                    apps = executor.installedApps()
                    usageAccess = hasUsageAccess()
                    deviceAdmin = com.controlme.agent.receiver.DeviceAdminReceiver
                        .isActive(this@MainActivity)
                }) { Text("Refresh installed apps") }
                LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    items(apps) { app ->
                        Card(Modifier.fillMaxWidth()) {
                            Row(
                                Modifier.fillMaxWidth().padding(12.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Column(Modifier.weight(1f)) {
                                    Text(app.label, style = MaterialTheme.typography.bodyLarge)
                                    Text(app.packageName, style = MaterialTheme.typography.bodySmall)
                                }
                                Text(if (app.isBlocked) "Blocked" else "Allowed")
                            }
                        }
                    }
                }
            }
        }
    }

    private fun hasUsageAccess(): Boolean {
        val appOps = getSystemService(Context.APP_OPS_SERVICE) as AppOpsManager
        val mode = appOps.checkOpNoThrow(
            AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), packageName
        )
        return mode == AppOpsManager.MODE_ALLOWED
    }
}
