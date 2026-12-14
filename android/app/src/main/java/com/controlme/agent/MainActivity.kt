package com.controlme.agent

import android.app.AppOpsManager
import android.app.admin.DevicePolicyManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.os.Build
import android.os.Bundle
import android.os.Process
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import com.controlme.agent.data.AppInfo
import com.controlme.agent.data.DeviceTokenStore
import com.controlme.agent.data.SupabaseClient
import com.controlme.agent.receiver.DeviceAdminReceiver
import com.controlme.agent.service.AppBlocker
import com.controlme.agent.service.CommandExecutor
import com.controlme.agent.service.CommandService
import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Agent UI (managed device), simple Arabic, Material 3.
 *
 * First run: a step-by-step wizard — pairing code + QR, on-device
 * approval, then the three permissions, each auto-checked on resume.
 * After linking: bottom tabs (home / permissions / log / settings).
 * Pairing never completes without the device owner's explicit tap on
 * "موافقة"; the device token is delivered by the server once and is
 * never shown or typed by hand (a paste fallback stays under
 * "عندي توكن جاهز" for the advanced flow).
 */
class MainActivity : ComponentActivity() {

    private lateinit var executor: CommandExecutor
    private val pairClient = SupabaseClient(deviceTokenProvider = { null })

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        executor = CommandExecutor(this)
        // A linked device must poll whenever the app is opened. The
        // service can be killed by the OS/OEM battery manager while
        // the UI still shows "linked"; without this, reopening the
        // app never restarted polling and the device stayed offline.
        if (DeviceTokenStore.hasToken(this)) {
            runCatching { CommandService.start(this) }
        }
        setContent { AgentApp() }
    }

    @Composable
    private fun AgentApp() {
        var linked by remember { mutableStateOf(DeviceTokenStore.hasToken(this@MainActivity)) }
        MaterialTheme {
            if (linked) MainTabs(onUnlinked = { linked = false })
            else Wizard(onLinked = { linked = true })
        }
    }

    // -----------------------------------------------------------------
    // First-run wizard
    // -----------------------------------------------------------------

    @Composable
    private fun Wizard(onLinked: () -> Unit) {
        var step by remember { mutableStateOf(0) } // 0 code, 1 approve, 2 a11y, 3 usage, 4 admin, 5 battery, 6 autostart, 7 done
        var pair by remember { mutableStateOf<SupabaseClient.PairStart?>(null) }
        var pairError by remember { mutableStateOf("") }
        var controllerEmail by remember { mutableStateOf<String?>(null) }
        var deviceName by remember { mutableStateOf<String?>(null) }
        var showPaste by remember { mutableStateOf(false) }
        val scope = rememberCoroutineScope()

        var accessibility by remember { mutableStateOf(AppBlocker.instance != null) }
        var usageAccess by remember { mutableStateOf(hasUsageAccess()) }
        var deviceAdmin by remember { mutableStateOf(DeviceAdminReceiver.isActive(this@MainActivity)) }
        var batteryExempt by remember { mutableStateOf(isBatteryExempt()) }

        fun refreshPerms() {
            accessibility = AppBlocker.instance != null
            usageAccess = hasUsageAccess()
            deviceAdmin = DeviceAdminReceiver.isActive(this@MainActivity)
            batteryExempt = isBatteryExempt()
        }
        OnResume { refreshPerms() }
        LaunchedEffect(step, accessibility, usageAccess, deviceAdmin, batteryExempt) {
            // Auto-advance permission steps as soon as each is granted.
            if (step == 2 && accessibility) step = 3
            else if (step == 3 && usageAccess) step = 4
            else if (step == 4 && deviceAdmin) step = 5
            else if (step == 5 && batteryExempt) step = 6
        }

        fun startPairing() {
            pairError = ""
            scope.launch {
                val started = withContext(Dispatchers.IO) {
                    runCatching {
                        pairClient.pairStart(
                            model = "${Build.MANUFACTURER} ${Build.MODEL}",
                            osVersion = "Android ${Build.VERSION.RELEASE}"
                        )
                    }.getOrNull()
                }
                if (started == null) pairError = "مش قادر أوصل للخادم. تأكد إن النت شغال ودوس «كود جديد»."
                else pair = started
            }
        }
        LaunchedEffect(Unit) { startPairing() }

        // Poll pairing status while waiting (steps 0-1).
        LaunchedEffect(pair, step) {
            val p = pair ?: return@LaunchedEffect
            while (step <= 1) {
                val st = withContext(Dispatchers.IO) {
                    runCatching { pairClient.pairStatus(p.pairingId, p.pairSecret) }.getOrNull()
                }
                when (st?.status) {
                    "claimed" -> {
                        controllerEmail = st.controllerEmail
                        deviceName = st.deviceName
                        step = 1
                    }
                    "approved" -> {
                        val token = st.token
                        if (token != null) {
                            DeviceTokenStore.save(this@MainActivity, token)
                            CommandService.start(this@MainActivity)
                            step = 2
                            refreshPerms()
                        }
                        break
                    }
                    "expired", "rejected" -> {
                        pairError = "الكود انتهت صلاحيته. دوس «كود جديد»."
                        pair = null
                        break
                    }
                }
                delay(3_000)
            }
        }

        Column(
            Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            Text("ربط الجهاز", fontSize = 26.sp, fontWeight = FontWeight.Bold)
            Text("الخطوة ${step + 1} من ٨", color = Color.Gray)

            when (step) {
                0 -> {
                    Text("اكتب الكود ده في لوحة التحكم (أو امسح الـ QR بكاميرتها):", fontSize = 17.sp)
                    val p = pair
                    if (p != null) {
                        Text(
                            p.code.chunked(3).joinToString(" "),
                            fontSize = 44.sp, fontWeight = FontWeight.Bold
                        )
                        val qr = remember(p.code) { qrBitmap("""{"code":"${p.code}"}""") }
                        qr?.let {
                            Image(it.asImageBitmap(), contentDescription = "QR", modifier = Modifier.size(220.dp))
                        }
                        Text("الكود صالح ١٠ دقايق. مستني اللوحة تكتبه…", color = Color.Gray)
                    } else {
                        Text("جارٍ طلب كود…", color = Color.Gray)
                    }
                    if (pairError.isNotEmpty()) Text(pairError, color = Color(0xFFB91C1C))
                    OutlinedButton(onClick = { pair = null; startPairing() }) { Text("كود جديد") }
                    TextButton(onClick = { showPaste = !showPaste }) { Text("عندي توكن جاهز (متقدم)") }
                    if (showPaste) PasteTokenCard(onLinked = { step = 2; refreshPerms() })
                }
                1 -> {
                    Text("طلب ربط جديد", fontSize = 22.sp, fontWeight = FontWeight.Bold)
                    Text(
                        "الحساب ${controllerEmail ?: ""} عايز يربط الجهاز ده" +
                            (deviceName?.let { " باسم «$it»" } ?: "") +
                            ". لو وافقت، الحساب ده هيقدر يبعت أوامر للجهاز (قفل تطبيقات، قفل الشاشة…). تقدر تفصل الربط في أي وقت من الإعدادات.",
                        fontSize = 17.sp
                    )
                    Button(
                        onClick = {
                            val p = pair ?: return@Button
                            scope.launch {
                                val ok = withContext(Dispatchers.IO) {
                                    runCatching { pairClient.pairApprove(p.pairingId, p.pairSecret) }
                                        .getOrDefault(false)
                                }
                                if (!ok) pairError = "الموافقة موصلتش. تأكد من النت وحاول تاني."
                                // Status poll picks up "approved" and saves the token.
                            }
                        },
                        modifier = Modifier.fillMaxWidth()
                    ) { Text("موافقة — اربط الجهاز", fontSize = 18.sp) }
                    OutlinedButton(
                        onClick = {
                            val p = pair ?: return@OutlinedButton
                            scope.launch {
                                withContext(Dispatchers.IO) {
                                    runCatching { pairClient.pairReject(p.pairingId, p.pairSecret) }
                                }
                                pair = null; step = 0; startPairing()
                            }
                        },
                        modifier = Modifier.fillMaxWidth()
                    ) { Text("رفض") }
                    if (pairError.isNotEmpty()) Text(pairError, color = Color(0xFFB91C1C))
                }
                2 -> PermissionStep(
                    title = "إمكانية الوصول",
                    why = "دي اللي بتخلي قفل التطبيقات يشتغل. دوس الزرار، اختار ControlMe من القائمة وفعّلها. لو الأندرويد منعها: الإعدادات ← التطبيقات ← ControlMe ← التلات نقط ← السماح بالإعدادات المقيدة.",
                    done = accessibility,
                    buttonText = "فتح إعدادات إمكانية الوصول"
                ) { startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) }
                3 -> PermissionStep(
                    title = "إذن الاستخدام",
                    why = "بيخلي التطبيق يعرف أنهي برنامج شغال دلوقتي عشان يطبق القفل صح.",
                    done = usageAccess,
                    buttonText = "فتح إعدادات إذن الاستخدام"
                ) { startActivity(Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS)) }
                4 -> PermissionStep(
                    title = "مسؤول الجهاز",
                    why = "بيخلي أمر قفل الشاشة يشتغل. تقدر تلغيه في أي وقت من الإعدادات.",
                    done = deviceAdmin,
                    buttonText = "تفعيل مسؤول الجهاز"
                ) { openDeviceAdmin() }
                5 -> PermissionStep(
                    title = "استثناء من توفير البطارية",
                    why = "من غيره، أجهزة شاومي وسامسونج وأوبو ممكن تقفل التطبيق في الخلفية والأوامر تتأخر. دوس الزرار واختار «سماح».",
                    done = batteryExempt,
                    buttonText = "طلب الاستثناء من توفير البطارية"
                ) {
                    startActivity(
                        Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS)
                            .setData(android.net.Uri.parse("package:$packageName"))
                    )
                }
                6 -> {
                    Text("التشغيل التلقائي", fontSize = 22.sp, fontWeight = FontWeight.Bold)
                    Text(
                        "خلي ControlMe يشتغل لوحده بعد إعادة تشغيل الموبايل. دوس الزرار، دور على ControlMe وفعّله، وبعدين ارجع ودوس «تم».",
                        fontSize = 16.sp
                    )
                    Button(onClick = { openAutostartSettings() }, modifier = Modifier.fillMaxWidth()) {
                        Text("فتح إعدادات التشغيل التلقائي", fontSize = 17.sp)
                    }
                    Button(onClick = { step = 7 }, modifier = Modifier.fillMaxWidth()) {
                        Text("تم، فعّلتها", fontSize = 17.sp)
                    }
                }
                else -> {
                    Text("خلصنا ✓", fontSize = 30.sp, fontWeight = FontWeight.Bold, color = Color(0xFF15803D))
                    Text("الجهاز مربوط وكل الصلاحيات جاهزة. الأوامر هتوصل تلقائيًا طول ما النت شغال.", fontSize = 17.sp)
                    Button(onClick = onLinked, modifier = Modifier.fillMaxWidth()) {
                        Text("ابدأ", fontSize = 18.sp)
                    }
                }
            }
            if (step in 2..6) {
                TextButton(onClick = { step += 1 }) { Text("تخطي دلوقتي — هفعّلها بعدين") }
            }
        }
    }

    @Composable
    private fun PermissionStep(
        title: String, why: String, done: Boolean, buttonText: String, onClick: () -> Unit
    ) {
        Text(title, fontSize = 22.sp, fontWeight = FontWeight.Bold)
        Text(why, fontSize = 16.sp)
        if (done) {
            Text("✓ مفعّلة", color = Color(0xFF15803D), fontWeight = FontWeight.Bold, fontSize = 18.sp)
        } else {
            Button(onClick = onClick, modifier = Modifier.fillMaxWidth()) { Text(buttonText, fontSize = 17.sp) }
            Text("ارجع هنا بعد التفعيل وهنكمل تلقائيًا.", color = Color.Gray)
        }
    }

    @Composable
    private fun PasteTokenCard(onLinked: () -> Unit) {
        var tokenInput by remember { mutableStateOf("") }
        var error by remember { mutableStateOf("") }
        Card(Modifier.fillMaxWidth()) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("الصق التوكن اللي عملته من اللوحة (قسم «متقدم»):")
                OutlinedTextField(
                    value = tokenInput,
                    onValueChange = { tokenInput = it },
                    label = { Text("التوكن (cm_live_…)") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                if (error.isNotEmpty()) Text(error, color = Color(0xFFB91C1C))
                Button(onClick = {
                    val token = tokenInput.trim()
                    if (token.startsWith("cm_live_")) {
                        DeviceTokenStore.save(this@MainActivity, token)
                        CommandService.start(this@MainActivity)
                        onLinked()
                    } else error = "التوكن مش صح — لازم يبدأ بـ cm_live_."
                }) { Text("ربط بالتوكن") }
            }
        }
    }

    // -----------------------------------------------------------------
    // After linking: bottom tabs
    // -----------------------------------------------------------------

    @Composable
    private fun MainTabs(onUnlinked: () -> Unit) {
        var tab by remember { mutableStateOf(0) }
        val prefs = getSharedPreferences("controlme", Context.MODE_PRIVATE)
        var consent by remember { mutableStateOf(prefs.getBoolean("screen_share_consent", false)) }
        var accessibility by remember { mutableStateOf(AppBlocker.instance != null) }
        var usageAccess by remember { mutableStateOf(hasUsageAccess()) }
        var deviceAdmin by remember { mutableStateOf(DeviceAdminReceiver.isActive(this@MainActivity)) }
        var apps by remember { mutableStateOf<List<AppInfo>>(emptyList()) }
        var confirmUnlink by remember { mutableStateOf(false) }
        var consentSynced by remember { mutableStateOf(prefs.getBoolean("screen_consent_synced", false)) }
        var lastFrameAt by remember { mutableStateOf(prefs.getLong("screen_last_frame_at", 0L)) }
        var screenError by remember { mutableStateOf(prefs.getString("screen_last_error", null)) }
        var updateVersion by remember { mutableStateOf<String?>(null) }
        LaunchedEffect(Unit) {
            updateVersion = withContext(Dispatchers.IO) { checkForUpdate() }
        }

        fun refresh() {
            accessibility = AppBlocker.instance != null
            usageAccess = hasUsageAccess()
            deviceAdmin = DeviceAdminReceiver.isActive(this@MainActivity)
            consent = prefs.getBoolean("screen_share_consent", false)
            consentSynced = prefs.getBoolean("screen_consent_synced", false)
            lastFrameAt = prefs.getLong("screen_last_frame_at", 0L)
            screenError = prefs.getString("screen_last_error", null)
        }
        OnResume { refresh() }
        // Permission states can change in Settings while this screen is
        // visible (e.g. Device Admin activated manually): re-check
        // periodically and on every tab switch so the UI never lies.
        LaunchedEffect(tab) { refresh() }
        LaunchedEffect(Unit) {
            while (true) { delay(2_000); refresh() }
        }

        Scaffold(
            bottomBar = {
                NavigationBar {
                    listOf("الرئيسية", "الصلاحيات", "الإعدادات").forEachIndexed { i, label ->
                        NavigationBarItem(
                            selected = tab == i,
                            onClick = { tab = i },
                            icon = { Text(listOf("🏠", "🔐", "⚙️")[i]) },
                            label = { Text(label) }
                        )
                    }
                }
            }
        ) { padding ->
            Column(
                Modifier.fillMaxSize().padding(padding)
                    .verticalScroll(rememberScrollState()).padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp)
            ) {
                when (tab) {
                    0 -> {
                        Text("ControlMe", fontSize = 24.sp, fontWeight = FontWeight.Bold)
                        Card(Modifier.fillMaxWidth()) {
                            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                val lastOk = prefs.getLong("last_server_ok_at", 0L)
                                val fresh = lastOk > 0 && System.currentTimeMillis() - lastOk < 120_000L
                                if (fresh) {
                                    Text("متصل ✓", fontSize = 26.sp, fontWeight = FontWeight.Bold, color = Color(0xFF15803D))
                                    Text("الجهاز مربوط بلوحة التحكم والأوامر بتوصل تلقائيًا.")
                                } else {
                                    Text("مش واصل للخادم", fontSize = 26.sp, fontWeight = FontWeight.Bold, color = Color(0xFFB91C1C))
                                    Text("الجهاز مربوط، بس التطبيق مش عارف يوصل للخادم دلوقتي. اتأكد إن النت شغال على الموبايل، واستنى ثواني.")
                                }
                                if (lastOk > 0) {
                                    Text(
                                        "آخر اتصال ناجح بالخادم: " + java.text.SimpleDateFormat("HH:mm:ss", java.util.Locale("ar", "EG")).format(java.util.Date(lastOk)),
                                        color = Color.Gray, fontSize = 13.sp
                                    )
                                }
                                val last = lastCmdLog()
                                Text(
                                    if (last == null) "لسه مفيش أوامر اتنفذت."
                                    else "آخر أمر: ${cmdLabel(last.first)} — ${if (last.second) "اتنفذ ✓" else "فشل"} (${last.third})",
                                    color = Color.Gray
                                )
                            }
                        }
                        updateVersion?.let { v ->
                            Card(Modifier.fillMaxWidth()) {
                                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                    Text("فيه تحديث جديد: إصدار $v", fontWeight = FontWeight.Bold, color = Color(0xFF15803D))
                                    Button(onClick = {
                                        startActivity(Intent(Intent.ACTION_VIEW, android.net.Uri.parse(
                                            "https://github.com/fatmakhaled5445-glitch/controlme/releases/latest/download/controlme.apk")))
                                    }) { Text("تحديث دلوقتي") }
                                }
                            }
                        }
                        if (!accessibility || !usageAccess || !deviceAdmin) {
                            Card(Modifier.fillMaxWidth()) {
                                Column(Modifier.padding(16.dp)) {
                                    Text("فيه صلاحيات ناقصة", fontWeight = FontWeight.Bold, color = Color(0xFFB45309))
                                    Text("من غيرها بعض الأوامر مش هتشتغل. روح تاب «الصلاحيات» وفعّل الناقص.", color = Color.Gray)
                                }
                            }
                        }
                    }
                    1 -> {
                        Text("الصلاحيات", fontSize = 22.sp, fontWeight = FontWeight.Bold)
                        PermissionRow(accessibility, "إمكانية الوصول", "لقفل التطبيقات.", "تفعيل إمكانية الوصول") {
                            startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
                        }
                        PermissionRow(usageAccess, "إذن الاستخدام", "لمعرفة البرنامج الشغال دلوقتي.", "تفعيل إذن الاستخدام") {
                            startActivity(Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS))
                        }
                        PermissionRow(deviceAdmin, "مسؤول الجهاز", "لقفل الشاشة عن بُعد.", "تفعيل مسؤول الجهاز") {
                            openDeviceAdmin()
                        }
                    }
                    else -> {
                        Text("الإعدادات", fontSize = 22.sp, fontWeight = FontWeight.Bold)
                        Card(Modifier.fillMaxWidth()) {
                            Column(Modifier.padding(16.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Column(Modifier.weight(1f)) {
                                        Text("مشاركة الشاشة", fontWeight = FontWeight.Bold, fontSize = 17.sp)
                                        Text(
                                            if (consent) "مسموحة — اللوحة تقدر تطلب تشوف الشاشة."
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
                                Text(
                                    when {
                                        !consent -> "الموافقة مقفولة."
                                        consentSynced -> "الموافقة وصلت للخادم ✓ — اللوحة تقدر تطلب المشاركة."
                                        else -> "الموافقة لسه ما وصلتش للخادم — استنى ثواني واتأكد إن النت شغال."
                                    },
                                    color = Color.Gray, fontSize = 13.sp
                                )
                                if (lastFrameAt > 0) {
                                    Text(
                                        "آخر صورة شاشة اتبعتت: " + java.text.SimpleDateFormat("HH:mm:ss", java.util.Locale("ar", "EG")).format(java.util.Date(lastFrameAt)),
                                        color = Color.Gray, fontSize = 13.sp
                                    )
                                }
                                screenError?.let {
                                    Text("آخر مشكلة في تصوير الشاشة: $it", color = Color(0xFFB91C1C), fontSize = 13.sp)
                                }
                            }
                        }
                        Text(
                            "إصدار التطبيق: " + (packageManager.getPackageInfo(packageName, 0).versionName ?: "?"),
                            color = Color.Gray, fontSize = 13.sp
                        )
                        OutlinedButton(onClick = { apps = executor.installedApps(); refresh() }) {
                            Text("عرض البرامج المثبتة وحالتها")
                        }
                        apps.forEach { app ->
                            Card(Modifier.fillMaxWidth()) {
                                Row(Modifier.fillMaxWidth().padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                                    Column(Modifier.weight(1f)) {
                                        Text(app.label, fontWeight = FontWeight.Bold)
                                        Text(app.packageName, color = Color.Gray, fontSize = 12.sp)
                                    }
                                    Text(
                                        if (app.isBlocked) "مقفول" else "مفتوح",
                                        color = if (app.isBlocked) Color(0xFFB91C1C) else Color(0xFF15803D)
                                    )
                                }
                            }
                        }
                        Spacer(Modifier.height(6.dp))
                        OutlinedButton(onClick = { confirmUnlink = true }, modifier = Modifier.fillMaxWidth()) {
                            Text("فصل الجهاز عن اللوحة", color = Color(0xFFB91C1C))
                        }
                    }
                }
            }
        }
        if (confirmUnlink) {
            AlertDialog(
                onDismissRequest = { confirmUnlink = false },
                title = { Text("فصل الجهاز؟") },
                text = { Text("الجهاز هيتوقف عن استقبال الأوامر فورًا. تقدر تربطه تاني في أي وقت بكود جديد.") },
                confirmButton = {
                    TextButton(onClick = {
                        DeviceTokenStore.clear(this@MainActivity)
                        stopService(Intent(this@MainActivity, CommandService::class.java))
                        confirmUnlink = false
                        onUnlinked()
                    }) { Text("فصل الجهاز") }
                },
                dismissButton = { TextButton(onClick = { confirmUnlink = false }) { Text("إلغاء") } }
            )
        }
    }

    @Composable
    private fun PermissionRow(done: Boolean, title: String, why: String, buttonText: String, onClick: () -> Unit) {
        Card(Modifier.fillMaxWidth()) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(
                    (if (done) "✓ " else "✗ ") + title + if (done) " — مفعّلة" else " — لسه مش مفعّلة",
                    fontSize = 18.sp, fontWeight = FontWeight.Bold,
                    color = if (done) Color(0xFF15803D) else Color(0xFFB45309)
                )
                Text(why, color = Color.Gray)
                if (!done) Button(onClick = onClick, modifier = Modifier.fillMaxWidth()) { Text(buttonText) }
            }
        }
    }

    // -----------------------------------------------------------------
    // Helpers
    // -----------------------------------------------------------------

    @Composable
    private fun OnResume(block: () -> Unit) {
        val owner = LocalLifecycleOwner.current
        DisposableEffect(owner) {
            val observer = LifecycleEventObserver { _, event ->
                if (event == Lifecycle.Event.ON_RESUME) block()
            }
            owner.lifecycle.addObserver(observer)
            onDispose { owner.lifecycle.removeObserver(observer) }
        }
    }

    private fun qrBitmap(content: String): Bitmap? = runCatching {
        val matrix = QRCodeWriter().encode(content, BarcodeFormat.QR_CODE, 512, 512)
        val bmp = Bitmap.createBitmap(512, 512, Bitmap.Config.RGB_565)
        for (x in 0 until 512) for (y in 0 until 512) {
            bmp.setPixel(x, y, if (matrix[x, y]) android.graphics.Color.BLACK else android.graphics.Color.WHITE)
        }
        bmp
    }.getOrNull()

    private fun cmdLabel(type: String): String = when (type) {
        "PING" -> "اختبار اتصال"
        "LOCK_DEVICE" -> "قفل الشاشة"
        "UNLOCK_DEVICE" -> "فتح الشاشة"
        "PRESS_HOME" -> "الشاشة الرئيسية"
        "PRESS_BACK" -> "رجوع"
        "LOCK_APP" -> "قفل تطبيق"
        "UNLOCK_APP" -> "فتح تطبيق"
        "BLOCK_APP" -> "حظر تطبيق"
        "ALLOW_APP" -> "إلغاء حظر"
        "TEMP_LOCK" -> "قفل مؤقت"
        "GET_INSTALLED_APPS" -> "قائمة التطبيقات"
        "TAKE_SCREENSHOT" -> "لقطة شاشة"
        "START_SCREEN_SHARE" -> "مشاركة الشاشة"
        "STOP_SCREEN_SHARE" -> "إيقاف المشاركة"
        "GET_USAGE" -> "إحصائيات الاستخدام"
        else -> type
    }

    private fun cmdLog(): List<Triple<String, Boolean, String>> {
        val prefs = getSharedPreferences("controlme", Context.MODE_PRIVATE)
        val fmt = SimpleDateFormat("d/M/yyyy h:mm a", Locale("ar", "EG"))
        return runCatching {
            val arr = JSONArray(prefs.getString("cmd_log", "[]"))
            (0 until arr.length()).map {
                val o = arr.getJSONObject(it)
                Triple(
                    o.optString("type"),
                    o.optBoolean("ok"),
                    fmt.format(Date(o.optLong("time")))
                )
            }
        }.getOrDefault(emptyList())
    }

    private fun lastCmdLog(): Triple<String, Boolean, String>? = cmdLog().lastOrNull()

    /** Open the system "activate device admin" screen. Some OEMs
     * silently swallow ACTION_ADD_DEVICE_ADMIN, so fall back to the
     * security settings list (Device admin apps) instead of a dead tap. */
    private fun openDeviceAdmin() {
        val direct = Intent(DevicePolicyManager.ACTION_ADD_DEVICE_ADMIN).apply {
            putExtra(DevicePolicyManager.EXTRA_DEVICE_ADMIN, DeviceAdminReceiver.component(this@MainActivity))
            putExtra(
                DevicePolicyManager.EXTRA_ADD_EXPLANATION,
                "ControlMe بيستخدم مسؤول الجهاز لقفل الشاشة بس عند وصول أمر قفل. تقدر تلغيه في أي وقت من الإعدادات."
            )
        }
        if (runCatching { startActivity(direct) }.isSuccess) return
        val opened = runCatching {
            startActivity(Intent("android.settings.DEVICE_ADMIN_SETTINGS"))
        }.isSuccess || runCatching {
            startActivity(Intent(Settings.ACTION_SECURITY_SETTINGS))
        }.isSuccess
        android.widget.Toast.makeText(
            this,
            if (opened) "دور على «تطبيقات مسؤول الجهاز» وفعّل ControlMe" else "افتح الإعدادات ← الأمان ← تطبيقات مسؤول الجهاز وفعّل ControlMe",
            android.widget.Toast.LENGTH_LONG
        ).show()
    }

    private fun isBatteryExempt(): Boolean {
        val pm = getSystemService(Context.POWER_SERVICE) as android.os.PowerManager
        return pm.isIgnoringBatteryOptimizations(packageName)
    }

    /** Autostart screens differ per manufacturer; try the known ones,
     * fall back to the app's system settings page. */
    private fun openAutostartSettings() {
        val candidates = listOf(
            Intent().setComponent(android.content.ComponentName(
                "com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity")),
            Intent().setComponent(android.content.ComponentName(
                "com.coloros.safecenter", "com.coloros.safecenter.permission.startup.StartupAppListActivity")),
            Intent().setComponent(android.content.ComponentName(
                "com.oppo.safe", "com.oppo.safe.permission.startup.StartupAppListActivity")),
            Intent().setComponent(android.content.ComponentName(
                "com.vivo.permissionmanager", "com.vivo.permissionmanager.activity.BgStartUpManagerActivity")),
            Intent().setComponent(android.content.ComponentName(
                "com.samsung.android.lool", "com.samsung.android.sm.ui.battery.BatteryActivity"))
        )
        for (intent in candidates) {
            if (runCatching { startActivity(intent) }.isSuccess) return
        }
        startActivity(
            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS)
                .setData(android.net.Uri.parse("package:$packageName"))
        )
    }

    /** Compare this build's version with the newest GitHub Release.
     * Returns the newer version string, or null (up to date / offline /
     * releases not public yet — never blocks the app). */
    private fun checkForUpdate(): String? = runCatching {
        val current = packageManager.getPackageInfo(packageName, 0).versionName ?: return null
        val conn = java.net.URL(
            "https://api.github.com/repos/fatmakhaled5445-glitch/controlme/releases/latest"
        ).openConnection() as java.net.HttpURLConnection
        conn.connectTimeout = 8000; conn.readTimeout = 8000
        conn.setRequestProperty("Accept", "application/vnd.github+json")
        if (conn.responseCode != 200) return null
        val tag = org.json.JSONObject(conn.inputStream.bufferedReader().readText())
            .optString("tag_name").removePrefix("v")
        if (tag.isBlank()) return null
        fun parts(v: String) = v.split(".").map { it.filter(Char::isDigit).toIntOrNull() ?: 0 }
        val a = parts(tag); val b = parts(current)
        for (i in 0 until maxOf(a.size, b.size)) {
            val x = a.getOrElse(i) { 0 }; val y = b.getOrElse(i) { 0 }
            if (x > y) return tag
            if (x < y) return null
        }
        null
    }.getOrNull()

    private fun hasUsageAccess(): Boolean {
        val appOps = getSystemService(Context.APP_OPS_SERVICE) as AppOpsManager
        val mode = appOps.checkOpNoThrow(
            AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), packageName
        )
        return mode == AppOpsManager.MODE_ALLOWED
    }
}
