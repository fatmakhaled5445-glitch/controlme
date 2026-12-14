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
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.controlme.agent.data.AppInfo
import com.controlme.agent.data.DeviceTokenStore
import com.controlme.agent.receiver.DeviceAdminReceiver
import com.controlme.agent.service.AppBlocker
import com.controlme.agent.service.CommandExecutor
import com.controlme.agent.service.CommandService

/**
 * Agent home screen (managed device) — simple Arabic UI.
 *
 * One screen, top to bottom:
 * 1) Big status: linked or not.
 * 2) If not linked: paste-token field + one big button.
 * 3) Permissions checklist with ✓/✗ and a button for each missing one.
 * 4) Screen-share consent switch (explicit, on-device).
 * 5) Installed apps list (informational).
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
        var linked by remember { mutableStateOf(DeviceTokenStore.hasToken(this@MainActivity)) }
        var changingToken by remember { mutableStateOf(false) }
        var tokenInput by remember { mutableStateOf("") }
        var tokenError by remember { mutableStateOf("") }
        var apps by remember { mutableStateOf<List<AppInfo>>(emptyList()) }
        var consent by remember { mutableStateOf(prefs.getBoolean("screen_share_consent", false)) }
        var usageAccess by remember { mutableStateOf(hasUsageAccess()) }
        var accessibility by remember { mutableStateOf(AppBlocker.instance != null) }
        var deviceAdmin by remember { mutableStateOf(DeviceAdminReceiver.isActive(this@MainActivity)) }

        fun refreshStates() {
            usageAccess = hasUsageAccess()
            accessibility = AppBlocker.instance != null
            deviceAdmin = DeviceAdminReceiver.isActive(this@MainActivity)
            linked = DeviceTokenStore.hasToken(this@MainActivity)
        }

        MaterialTheme {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState())
                    .padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp)
            ) {
                Text(
                    "ControlMe",
                    style = MaterialTheme.typography.headlineMedium,
                    fontWeight = FontWeight.Bold
                )
                Text(
                    "التطبيق ده بيربط الجهاز بلوحة التحكم عشان الأوامر توصله. " +
                        "الجهاز: ${Build.MANUFACTURER} ${Build.MODEL}",
                    color = Color.Gray
                )

                // ---- 1) Status ----
                Card(Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        if (linked && !changingToken) {
                            Text(
                                "✓ الجهاز مربوط",
                                fontSize = 22.sp, fontWeight = FontWeight.Bold,
                                color = Color(0xFF15803D)
                            )
                            Text("التوكن محفوظ على الجهاز ده بس، والأوامر بتوصل تلقائيًا طول ما النت شغال.")
                            Spacer(Modifier.height(4.dp))
                            OutlinedButton(onClick = {
                                changingToken = true
                                tokenInput = ""
                                tokenError = ""
                            }) { Text("تغيير التوكن") }
                        } else {
                            Text(
                                "الجهاز لسه مش مربوط",
                                fontSize = 22.sp, fontWeight = FontWeight.Bold,
                                color = Color(0xFFB45309)
                            )
                            Text("١) من لوحة التحكم، اعملي توكن للجهاز ده وانسخيه.")
                            Text("٢) الصقي التوكن في الخانة اللي تحت.")
                            Text("٣) دوسي «ربط الجهاز».")
                            Spacer(Modifier.height(4.dp))
                            OutlinedTextField(
                                value = tokenInput,
                                onValueChange = { tokenInput = it },
                                label = { Text("التوكن (بيبدأ بـ cm_live_)") },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth()
                            )
                            if (tokenError.isNotEmpty()) {
                                Text(tokenError, color = Color(0xFFB91C1C))
                            }
                            Button(
                                onClick = {
                                    val token = tokenInput.trim()
                                    if (token.startsWith("cm_live_")) {
                                        DeviceTokenStore.save(this@MainActivity, token)
                                        tokenInput = ""
                                        tokenError = ""
                                        changingToken = false
                                        linked = true
                                        CommandService.start(this@MainActivity)
                                    } else {
                                        tokenError = "التوكن مش صح — لازم يبدأ بـ cm_live_. انسخيه من اللوحة زي ما هو."
                                    }
                                },
                                modifier = Modifier.fillMaxWidth()
                            ) { Text("ربط الجهاز", fontSize = 18.sp) }
                            if (changingToken) {
                                OutlinedButton(onClick = { changingToken = false }) {
                                    Text("إلغاء — خلي التوكن القديم")
                                }
                            }
                        }
                    }
                }

                // ---- 2) Permissions checklist ----
                Card(Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text("الصلاحيات المطلوبة", fontSize = 19.sp, fontWeight = FontWeight.Bold)
                        Text("فعّلي التلاتة دول مرة واحدة، وكل واحدة بتاخد ثواني:", color = Color.Gray)

                        PermissionRow(
                            done = accessibility,
                            title = "إمكانية الوصول",
                            why = "عشان قفل التطبيقات يشتغل. لو الأندرويد منعها: الإعدادات ← التطبيقات ← ControlMe ← التلات نقط ← السماح بالإعدادات المقيدة.",
                            buttonText = "تفعيل إمكانية الوصول"
                        ) {
                            startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
                        }
                        PermissionRow(
                            done = usageAccess,
                            title = "إذن الاستخدام",
                            why = "عشان التطبيق يعرف أنهي برنامج شغال دلوقتي.",
                            buttonText = "تفعيل إذن الاستخدام"
                        ) {
                            startActivity(Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS))
                        }
                        PermissionRow(
                            done = deviceAdmin,
                            title = "مسؤول الجهاز",
                            why = "عشان أمر قفل الشاشة يشتغل. تقدر تلغيها في أي وقت من الإعدادات.",
                            buttonText = "تفعيل مسؤول الجهاز"
                        ) {
                            startActivity(
                                Intent(DevicePolicyManager.ACTION_ADD_DEVICE_ADMIN).apply {
                                    putExtra(
                                        DevicePolicyManager.EXTRA_DEVICE_ADMIN,
                                        DeviceAdminReceiver.component(this@MainActivity)
                                    )
                                    putExtra(
                                        DevicePolicyManager.EXTRA_ADD_EXPLANATION,
                                        "ControlMe بيستخدم مسؤول الجهاز لقفل الشاشة بس عند وصول أمر قفل. تقدر تلغيه في أي وقت من الإعدادات."
                                    )
                                }
                            )
                        }
                        OutlinedButton(onClick = { refreshStates() }) {
                            Text("تحديث حالة الصلاحيات")
                        }
                    }
                }

                // ---- 3) Screen-share consent ----
                Card(Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(16.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text("مشاركة الشاشة", fontSize = 17.sp, fontWeight = FontWeight.Bold)
                                Text(
                                    if (consent) "مسموحة — لوحة التحكم تقدر تطلب تشوف الشاشة."
                                    else "مقفولة — الشاشة مش بتتشارك أبدًا.",
                                    color = Color.Gray
                                )
                            }
                            Switch(
                                checked = consent,
                                onCheckedChange = {
                                    consent = it
                                    prefs.edit().putBoolean("screen_share_consent", it).apply()
                                }
                            )
                        }
                    }
                }

                // ---- 4) Installed apps (informational) ----
                OutlinedButton(onClick = {
                    apps = executor.installedApps()
                    refreshStates()
                }) { Text("عرض البرامج المثبتة وحالتها") }
                apps.forEach { app ->
                    Card(Modifier.fillMaxWidth()) {
                        Row(
                            Modifier.fillMaxWidth().padding(12.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column(Modifier.weight(1f)) {
                                Text(app.label, style = MaterialTheme.typography.bodyLarge)
                                Text(app.packageName, style = MaterialTheme.typography.bodySmall, color = Color.Gray)
                            }
                            Text(
                                if (app.isBlocked) "مقفول" else "مفتوح",
                                color = if (app.isBlocked) Color(0xFFB91C1C) else Color(0xFF15803D)
                            )
                        }
                    }
                }
                Spacer(Modifier.height(8.dp))
            }
        }
    }

    @Composable
    private fun PermissionRow(
        done: Boolean,
        title: String,
        why: String,
        buttonText: String,
        onClick: () -> Unit
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(
                (if (done) "✓ " else "✗ ") + title + if (done) " — مفعّلة" else " — لسه مش مفعّلة",
                fontSize = 17.sp,
                fontWeight = FontWeight.Bold,
                color = if (done) Color(0xFF15803D) else Color(0xFFB45309)
            )
            Text(why, color = Color.Gray)
            if (!done) {
                Button(onClick = onClick, modifier = Modifier.fillMaxWidth()) { Text(buttonText) }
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
