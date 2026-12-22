package com.controlme.agent

import android.Manifest
import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.DateRange
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import com.controlme.agent.data.AccountClient
import com.controlme.agent.data.AccountStore
import com.controlme.agent.data.AppInfo
import com.controlme.agent.data.DeviceTokenStore
import com.controlme.agent.data.SupabaseClient
import com.controlme.agent.receiver.DeviceAdminReceiver
import com.controlme.agent.service.AppBlocker
import com.controlme.agent.service.AppCategories
import com.controlme.agent.service.CommandExecutor
import com.controlme.agent.service.CommandService
import com.controlme.agent.service.UsageTracker
import com.controlme.agent.ui.APP_NAME
import com.controlme.agent.ui.AppCard
import com.controlme.agent.ui.AppRowUi
import com.controlme.agent.ui.AppTheme
import com.controlme.agent.ui.ApproveScreen
import com.controlme.agent.ui.DayUi
import com.controlme.agent.ui.AccountScreen
import com.controlme.agent.ui.AccountTaskUi
import com.controlme.agent.ui.AccountUi
import com.controlme.agent.ui.HomeScreen
import com.controlme.agent.ui.HomeUi
import com.controlme.agent.ui.LocalStatus
import com.controlme.agent.ui.LogUi
import com.controlme.agent.ui.Muted
import com.controlme.agent.ui.PairCodeScreen
import com.controlme.agent.ui.PasteTokenCard
import com.controlme.agent.ui.RestrictionUi
import com.controlme.agent.ui.SecondaryButton
import com.controlme.agent.ui.SettingsScreen
import com.controlme.agent.ui.SettingsUi
import com.controlme.agent.ui.SetupChecklist
import com.controlme.agent.ui.SetupDoneScreen
import com.controlme.agent.ui.SetupStep
import com.controlme.agent.ui.SetupStepScreen
import com.controlme.agent.ui.StepIcons
import com.controlme.agent.ui.StepKind
import com.controlme.agent.ui.Tone
import com.controlme.agent.ui.UsageScreen
import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale

/**
 * The managed device's app (simple Arabic, RTL).
 *
 * First run, in one line of screens: pairing code → the device owner
 * approves on this phone → each permission, one at a time (usage data,
 * accessibility, screen sharing, notifications, device admin, battery,
 * maker autostart). Every step opens the exact system screen; the app
 * re-checks on return and moves on by itself. Screen sharing is a plain
 * yes/no here and can be turned off at any time in Settings.
 *
 * After linking: bottom tabs (home / my usage / permissions / settings).
 * The screens themselves live in ui/ and only draw plain data; this class
 * reads the real phone state and handles the taps.
 */
class MainActivity : ComponentActivity() {

    companion object {
        /** Opened from the "usage counting is off" notification. */
        const val EXTRA_FIX_USAGE = "fix_usage"
    }

    private lateinit var executor: CommandExecutor
    private val pairClient = SupabaseClient(deviceTokenProvider = { null })
    // Optional owner-account layer — kept entirely separate from the
    // device token (see AccountStore / AccountClient). Signing in here
    // never grants device control; signing out never unpairs.
    private val accountClient by lazy { AccountClient(applicationContext) }
    private val prefs by lazy { getSharedPreferences("controlme", Context.MODE_PRIVATE) }
    // Arabic words (ص/م, weekday names) with the same 0-9 digits used
    // everywhere else in the app.
    private val arLocale: Locale = Locale.forLanguageTag("ar-EG-u-nu-latn")

    /** Bumped whenever something outside Compose may have changed. */
    private var tick by mutableIntStateOf(0)

    /** The user's chosen colour theme (persisted in prefs). */
    private var themeId by mutableStateOf(com.controlme.agent.ui.AppThemeId.System)
    private fun setTheme(id: com.controlme.agent.ui.AppThemeId) {
        themeId = id
        prefs.edit().putString("cm_theme", id.name).apply()
    }

    private val notifLauncher = registerForActivityResult(ActivityResultContracts.RequestPermission()) {
        prefs.edit().putBoolean("notif_asked", true).apply()
        tick++
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        executor = CommandExecutor(this)
        // A linked device must poll whenever the app is opened: the
        // service can be killed by the OS/OEM battery manager while the
        // UI still shows "linked"; reopening restarts it.
        if (DeviceTokenStore.hasToken(this)) {
            runCatching { CommandService.start(this) }
        }
        themeId = com.controlme.agent.ui.AppThemeId.from(prefs.getString("cm_theme", null))
        setContent { AppTheme(themeId) { Root() } }
        if (savedInstanceState == null) handleFixUsage(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleFixUsage(intent)
    }

    private fun handleFixUsage(i: Intent?) {
        if (i?.getBooleanExtra(EXTRA_FIX_USAGE, false) == true && !hasUsageAccess()) openUsageAccess()
    }

    /** Straight to this app's own switch where the phone supports it,
     *  otherwise the list of apps. */
    private fun openUsageAccess() {
        val direct = Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS, android.net.Uri.parse("package:$packageName"))
        if (runCatching { startActivity(direct) }.isFailure) openSettings(Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS))
    }

    @Composable
    private fun Root() {
        var linked by remember { mutableStateOf(DeviceTokenStore.hasToken(this@MainActivity)) }
        OnResume { tick++ }
        LaunchedEffect(Unit) { while (true) { delay(2_000); tick++ } }
        if (linked) MainTabs(onUnlinked = { linked = false })
        else FirstRun(onLinked = { linked = true })
    }

    // =================================================================
    // Permission steps (shared by first run and the permissions tab)
    // =================================================================

    private val oemAutostart: Boolean by lazy {
        val maker = Build.MANUFACTURER.lowercase()
        listOf("xiaomi", "redmi", "poco", "oppo", "realme", "oneplus", "vivo", "huawei", "honor")
            .any { maker.contains(it) }
    }

    private fun buildSteps(): List<SetupStep> {
        val usage = hasUsageAccess()
        val access = isAccessibilityOn()
        val overlay = Settings.canDrawOverlays(this)
        val steps = mutableListOf(
            SetupStep(
                key = "usage", title = "بيانات الاستخدام",
                why = "عشان نعرف التطبيق المفتوح ونحسب وقت الشاشة. أرقام بس — مش بنشوف أي محتوى.",
                howTo = listOf("دوس الزرار تحت", "اختار «$APP_NAME» من القائمة", "فعّل «السماح بالوصول لبيانات الاستخدام»"),
                button = "افتح إعدادات بيانات الاستخدام", done = usage, optional = false,
                kind = StepKind.SETTINGS, icon = StepIcons.usage
            ),
            SetupStep(
                key = "overlay", title = "الظهور فوق التطبيقات",
                why = "دي اللي بتخلي قفل التطبيقات وحدود الوقت يشتغلوا: لما تفتح تطبيق مقفول تظهر شاشة القفل فوقه. بتشتغل مع كل التطبيقات، حتى إنستاباي والبنوك.",
                howTo = listOf("دوس الزرار تحت", "فعّل «السماح بالظهور فوق التطبيقات الأخرى»", "ارجع للتطبيق"),
                button = "افتح الإعداد", done = overlay || access, optional = false,
                kind = StepKind.SETTINGS, icon = StepIcons.overlay
            ),
            SetupStep(
                key = "access", title = "إمكانية الوصول (اختياري)",
                why = "بتخلي القفل أسرع، وبتشغّل أوامر «الرئيسية» و«رجوع» ومشاركة الشاشة.\n" +
                    "⚠️ إنستاباي وتطبيقات البنوك والمحافظ بترفض تفتح وهي متفعّلة. لو بتستخدمها، سيبها مقفولة — القفل هيفضل شغال عادي.",
                howTo = listOf("دوس الزرار تحت", "ادخل على «التطبيقات المثبتة» أو «الخدمات المثبتة»",
                    "اختار «$APP_NAME» وفعّله، ووافق على الرسالة"),
                button = "افتح إعدادات إمكانية الوصول", done = access, optional = true,
                kind = StepKind.SETTINGS, icon = StepIcons.access
            ),
            SetupStep(
                key = "screen", title = "مشاركة الشاشة",
                why = "لو سمحت، المتحكم يقدر يطلب يشوف شاشتك لمدة أقصاها 10 دقايق، وهيظهرلك تنبيه طول ما المشاركة شغالة، وتقدر توقفها في أي لحظة." +
                    if (!access) " (هتشتغل بعد تفعيل «إمكانية الوصول».)" else "",
                howTo = emptyList(),
                button = "اسمح بمشاركة الشاشة",
                done = prefs.getBoolean("screen_share_consent", false), optional = true,
                kind = StepKind.CONSENT, icon = StepIcons.screen,
                unsupported = if (Build.VERSION.SDK_INT < 30) "مشاركة الشاشة محتاجة أندرويد 11 أو أحدث." else null
            )
        )
        if (Build.VERSION.SDK_INT >= 33) {
            steps += SetupStep(
                key = "notify", title = "الإشعارات",
                why = "عشان يظهرلك إشعار لما يوصل أمر، أو لما الشاشة تتشارك، أو لما تطبيق يتقفل.",
                howTo = listOf("دوس الزرار تحت", "اختار «السماح» في الرسالة اللي هتظهر"),
                button = "اسمح بالإشعارات",
                done = NotificationManagerCompat.from(this).areNotificationsEnabled(), optional = true,
                kind = StepKind.RUNTIME, icon = StepIcons.notify
            )
        }
        steps += SetupStep(
            key = "admin", title = "قفل الشاشة عن بُعد",
            why = "بيخلي أمر «قفل الشاشة» يشتغل. ده بس اللي بيتطلب — تقدر تلغيه في أي وقت.",
            howTo = listOf("دوس الزرار تحت", "دوس «تفعيل تطبيق مشرف الجهاز» في آخر الصفحة"),
            button = "فعّل قفل الشاشة", done = DeviceAdminReceiver.isActive(this), optional = true,
            kind = StepKind.SETTINGS, icon = StepIcons.admin
        )
        steps += SetupStep(
            key = "battery", title = "التشغيل في الخلفية",
            why = "من غيره الموبايل ممكن يقفل التطبيق عشان يوفّر بطارية، والأوامر توصل متأخر.",
            howTo = listOf("دوس الزرار تحت", "اختار «السماح» أو «غير مقيد»"),
            button = "اسمح بالتشغيل في الخلفية",
            // Some makers' own battery screens don't report back to Android;
            // there, once the user says it's done we believe them instead of
            // asking again forever.
            done = isBatteryExempt() || (oemAutostart && prefs.getBoolean("battery_confirmed", false)),
            optional = false,
            kind = if (oemAutostart && prefs.getBoolean("battery_tried", false)) StepKind.CONFIRM else StepKind.SETTINGS,
            icon = StepIcons.battery
        )
        if (oemAutostart) {
            steps += SetupStep(
                key = "autostart", title = "التشغيل التلقائي",
                why = "موبايلات ${Build.MANUFACTURER} بتمنع التطبيقات تشتغل لوحدها بعد إعادة التشغيل. مقدرش أتأكد منها لوحدي، فقولّي لما تفعّلها.",
                howTo = listOf("دوس الزرار تحت", "دوّر على «$APP_NAME» وفعّله", "ارجع ودوس «تم، فعّلته»"),
                button = "افتح إعدادات التشغيل التلقائي",
                done = prefs.getBoolean("autostart_confirmed", false), optional = true,
                kind = StepKind.CONFIRM, icon = StepIcons.autostart
            )
        }
        return steps
    }

    /** Accessibility as the system sees it. [AppBlocker.instance] alone
     * is null for a moment while Android (re)connects the service — e.g.
     * right after the app is opened — which used to flash "missing" and
     * nag for a permission that was already given. */
    private fun isAccessibilityOn(): Boolean {
        if (AppBlocker.instance != null) return true
        val enabled = Settings.Secure.getString(contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES) ?: return false
        val me = ComponentName(this, AppBlocker::class.java)
        return enabled.split(':').any { ComponentName.unflattenFromString(it) == me }
    }

    /** Only REQUIRED steps that are really off count as "missing". Optional
     * ones (screen share, accessibility, lock screen, notifications,
     * autostart) are offered once during setup and never nagged about. */
    private fun missingRequired(steps: List<SetupStep>) =
        steps.filter { !it.optional && !it.done && it.unsupported == null }

    private fun skippedSteps(): Set<String> = prefs.getStringSet("setup_skipped", emptySet())!!

    private fun skip(key: String) {
        prefs.edit().putStringSet("setup_skipped", skippedSteps() + key).apply(); tick++
    }

    /** The big button of a step: take the user to the right place. */
    private fun doStep(step: SetupStep) {
        when (step.key) {
            "usage" -> openUsageAccess()
            "access" -> openSettings(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
            "overlay" -> openSettings(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, android.net.Uri.parse("package:$packageName")))
            "screen" -> setConsent(true)
            "notify" -> requestNotifications()
            "admin" -> openDeviceAdmin()
            "battery" -> { prefs.edit().putBoolean("battery_tried", true).apply(); openBatteryExemption() }
            "autostart" -> openAutostart()
        }
        tick++
    }

    /** Second button: "مش دلوقتي" (screen) or "تم، فعّلته" (autostart). */
    private fun declineStep(step: SetupStep) {
        if (step.key == "autostart") prefs.edit().putBoolean("autostart_confirmed", true).apply()
        else if (step.key == "battery") prefs.edit().putBoolean("battery_confirmed", true).apply()
        else skip(step.key)
        tick++
    }

    private fun openSettings(intent: Intent) {
        if (runCatching { startActivity(intent) }.isFailure) openAppDetails()
    }

    private fun requestNotifications() {
        if (Build.VERSION.SDK_INT < 33) return
        val asked = prefs.getBoolean("notif_asked", false)
        if (asked && !shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS)) {
            // Android stops showing the pop-up after two refusals:
            // open the app's notification settings instead.
            openSettings(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, packageName))
        } else {
            notifLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }

    private fun setConsent(on: Boolean) {
        val e = prefs.edit().putBoolean("screen_share_consent", on)
        if (!on) e.putBoolean("screen_sharing", false)
        e.apply()
        if (on) prefs.edit().putStringSet("setup_skipped", skippedSteps() - "screen").apply()
        // The service mirrors consent to the server on its next cycle.
        runCatching { CommandService.triggerPoll(this) }
        tick++
    }

    private fun setRemoteInputConsent(on: Boolean) {
        prefs.edit().putBoolean("screen_remote_input", on).apply()
        // The service mirrors this to the server on its next cycle.
        runCatching { CommandService.triggerPoll(this) }
        tick++
    }

    private fun stopSharing() {
        prefs.edit().putBoolean("screen_sharing", false).putBoolean("screenshot_once", false).apply()
        tick++
    }

    /** Remembers which steps were done a moment ago, to say "تمام ✓". */
    @Composable
    private fun rememberJustDone(steps: List<SetupStep>): String? {
        var prevDone by remember { mutableStateOf<Set<String>?>(null) }
        var just by remember { mutableStateOf<String?>(null) }
        val nowDone = steps.filter { it.done }.map { it.key }.toSet()
        LaunchedEffect(nowDone) {
            val before = prevDone
            prevDone = nowDone
            val fresh = if (before == null) emptySet() else nowDone - before
            if (fresh.isNotEmpty()) {
                just = steps.firstOrNull { it.key == fresh.first() }?.title
                delay(2_500)
                just = null
            }
        }
        return just
    }

    @Composable
    private fun RestrictedSettingsHelp(step: SetupStep) {
        if (step.key != "access" || step.done || Build.VERSION.SDK_INT < 33) return
        AppCard {
            Text("الزرار رمادي ومش راضي يتفعّل؟", fontWeight = FontWeight.SemiBold)
            Muted("ده طبيعي في أندرويد 13+ لتطبيق متنزّل من برّه المتجر: افتح معلومات التطبيق ← دوس ⋮ فوق ← «السماح بالإعدادات المقيدة»، وبعدين ارجع ودوس الزرار تاني.", size = 13)
            SecondaryButton("فتح معلومات التطبيق", onClick = { openAppDetails() })
        }
    }

    // =================================================================
    // First run: code → approve → permissions → done
    // =================================================================

    @Composable
    private fun FirstRun(onLinked: () -> Unit) {
        var phase by remember { mutableIntStateOf(0) } // 0 code, 1 approve, 2 permissions, 3 done
        var pair by remember { mutableStateOf<SupabaseClient.PairStart?>(null) }
        var pairError by remember { mutableStateOf("") }
        var controller by remember { mutableStateOf<String?>(null) }
        var deviceName by remember { mutableStateOf<String?>(null) }
        var approving by remember { mutableStateOf(false) }
        var now by remember { mutableStateOf(System.currentTimeMillis()) }
        val scope = rememberCoroutineScope()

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
                if (started == null) pairError = "مش قادر أوصل للخادم. اتأكد إن النت شغال وجرّب تاني."
                else pair = started
            }
        }
        LaunchedEffect(Unit) { startPairing() }
        LaunchedEffect(phase) { while (phase == 0) { now = System.currentTimeMillis(); delay(1_000) } }

        // Poll pairing status while waiting (phases 0-1).
        LaunchedEffect(pair, phase) {
            val p = pair ?: return@LaunchedEffect
            // The server forgets a code after 10 minutes. Renew it a little
            // early so the code on screen is always one the dashboard accepts.
            val renewAtMs = runCatching { java.time.Instant.parse(p.expiresAt).toEpochMilli() }
                .getOrDefault(System.currentTimeMillis() + 10 * 60_000L) - 30_000L
            while (phase <= 1) {
                if (phase == 0 && System.currentTimeMillis() >= renewAtMs) {
                    startPairing()
                    break
                }
                val st = withContext(Dispatchers.IO) {
                    runCatching { pairClient.pairStatus(p.pairingId, p.pairSecret) }.getOrNull()
                }
                when (st?.status) {
                    "claimed" -> {
                        controller = st.controllerEmail
                        deviceName = st.deviceName
                        phase = 1
                    }
                    "approved" -> {
                        val token = st.token
                        if (token != null) {
                            DeviceTokenStore.save(this@MainActivity, token)
                            prefs.edit()
                                .putString("controller_email", controller)
                                .putString("device_name", deviceName)
                                .apply()
                            CommandService.start(this@MainActivity)
                            approving = false
                            phase = 2
                            tick++
                        }
                        break
                    }
                    "expired" -> {
                        // Nobody used the code in time: show a fresh one.
                        phase = 0
                        startPairing()
                        break
                    }
                    "rejected" -> {
                        pairError = "اترفض الطلب. دوس «جرّب تاني» لو عايز تربط من جديد."
                        pair = null
                        phase = 0
                        break
                    }
                }
                delay(2_500)
            }
        }

        when (phase) {
            0 -> {
                val p = pair
                val qr = remember(p?.code) { p?.let { qrBitmap("""{"code":"${it.code}"}""") } }
                val left = p?.let {
                    runCatching { java.time.Instant.parse(it.expiresAt).toEpochMilli() - 30_000L - now }
                        .getOrDefault(0L)
                }?.let { (it / 1000).toInt().coerceAtLeast(0) } ?: 0
                PairCodeScreen(
                    code = p?.code, qr = qr, secondsLeft = left, error = pairError,
                    onNewCode = { pair = null; startPairing() },
                    pasteSlot = {
                        PasteTokenCard { token ->
                            if (!token.startsWith("cm_live_")) "التوكن مش صح — لازم يبدأ بـ cm_live_."
                            else {
                                DeviceTokenStore.save(this@MainActivity, token)
                                CommandService.start(this@MainActivity)
                                phase = 2; tick++
                                null
                            }
                        }
                    }
                )
            }
            1 -> ApproveScreen(
                controller = controller, deviceName = deviceName, busy = approving, error = pairError,
                onApprove = {
                    val p = pair ?: return@ApproveScreen
                    approving = true; pairError = ""
                    scope.launch {
                        val ok = withContext(Dispatchers.IO) {
                            runCatching { pairClient.pairApprove(p.pairingId, p.pairSecret) }.getOrDefault(false)
                        }
                        // The status poll picks up "approved" and saves the token.
                        if (!ok) { approving = false; pairError = "الموافقة ما وصلتش. اتأكد من النت وجرّب تاني." }
                    }
                },
                onReject = {
                    val p = pair ?: return@ApproveScreen
                    scope.launch {
                        withContext(Dispatchers.IO) { runCatching { pairClient.pairReject(p.pairingId, p.pairSecret) } }
                        pair = null; phase = 0; startPairing()
                    }
                }
            )
            2 -> {
                @Suppress("UNUSED_VARIABLE") val t = tick // re-read on every tick
                val steps = buildSteps()
                val skipped = skippedSteps()
                val justDone = rememberJustDone(steps)
                val current = steps.indexOfFirst { !it.done && it.unsupported == null && it.key !in skipped }
                if (current == -1) {
                    LaunchedEffect(Unit) { phase = 3 }
                } else {
                    SetupStepScreen(
                        steps = steps, current = current, justDone = justDone, inFirstRun = true,
                        onAction = ::doStep, onSkip = { skip(it.key) }, onDecline = ::declineStep,
                        onBackToList = null, helpSlot = { RestrictedSettingsHelp(it) }
                    )
                }
            }
            else -> {
                @Suppress("UNUSED_VARIABLE") val t = tick
                val steps = buildSteps()
                SetupDoneScreen(skipped = steps.count { !it.done && it.unsupported == null }, onStart = onLinked)
            }
        }
    }

    // =================================================================
    // After linking: tabs
    // =================================================================

    @Composable
    private fun MainTabs(onUnlinked: () -> Unit) {
        var tab by remember { mutableIntStateOf(0) }
        var permStep by remember { mutableStateOf<Int?>(null) }   // a step opened from the list
        var permFlow by remember { mutableStateOf(false) }        // "كمّل الإعداد" walk-through
        var showLog by remember { mutableStateOf(false) }
        var apps by remember { mutableStateOf<List<AppInfo>>(emptyList()) }
        var confirmUnlink by remember { mutableStateOf(false) }
        var updateVersion by remember { mutableStateOf<String?>(null) }
        var home by remember { mutableStateOf<HomeData?>(null) }
        var days by remember { mutableStateOf<List<DayUi>>(emptyList()) }
        var showAccount by remember { mutableStateOf(false) }
        var account by remember { mutableStateOf(AccountUi(signedIn = accountClient.isSignedIn(), email = accountClient.email())) }
        val scope = rememberCoroutineScope()
        fun reloadAccountTasks() {
            scope.launch {
                account = account.copy(loading = true, tasksFailed = false)
                val list = withContext(Dispatchers.IO) { accountClient.fetchTasks() }
                account = account.copy(
                    loading = false, tasksFailed = list == null,
                    tasks = list?.map { AccountTaskUi(it.title, it.done) } ?: emptyList(),
                    signedIn = accountClient.isSignedIn(), email = accountClient.email()
                )
            }
        }
        LaunchedEffect(showAccount) { if (showAccount && account.signedIn) reloadAccountTasks() }

        if (showAccount) {
            AccountScreen(
                ui = account,
                onSignIn = { e, p ->
                    scope.launch {
                        account = account.copy(loading = true, error = null)
                        val r = withContext(Dispatchers.IO) { accountClient.signIn(e, p) }
                        account = when (r) {
                            is AccountClient.AuthResult.Ok ->
                                account.copy(loading = false, error = null, signedIn = true, email = accountClient.email())
                            is AccountClient.AuthResult.Error ->
                                account.copy(loading = false, error = r.message)
                        }
                        if (account.signedIn) reloadAccountTasks()
                    }
                },
                onSignOut = {
                    scope.launch {
                        withContext(Dispatchers.IO) { accountClient.signOut() }
                        account = AccountUi(signedIn = false)
                    }
                },
                onRefresh = { reloadAccountTasks() },
                onBack = { showAccount = false }
            )
            return
        }

        LaunchedEffect(Unit) {
            val v = withContext(Dispatchers.IO) { checkForUpdate() }
            // Don't show a version the user already said "later" to; and once
            // she updates, checkForUpdate returns null anyway (versions match).
            val dismissed = prefs.getString("update_dismissed_version", null)
            updateVersion = if (v != null && v != dismissed) v else null
        }
        LaunchedEffect(Unit) {
            while (true) { home = withContext(Dispatchers.IO) { loadHome() }; delay(10_000) }
        }
        LaunchedEffect(tab) {
            while (tab == 1) { days = withContext(Dispatchers.IO) { loadDays() }; delay(30_000) }
        }

        @Suppress("UNUSED_VARIABLE") val t = tick
        val steps = buildSteps()
        val consent = prefs.getBoolean("screen_share_consent", false)
        val sharing = consent && prefs.getBoolean("screen_sharing", false) &&
            System.currentTimeMillis() - prefs.getLong("screen_sharing_since", 0L) < 10 * 60_000L

        Scaffold(
            bottomBar = {
                NavigationBar {
                    val items = listOf(
                        "الرئيسية" to Icons.Filled.Home, "استخدامي" to Icons.Filled.DateRange,
                        "الصلاحيات" to Icons.Filled.Lock, "الإعدادات" to Icons.Filled.Settings
                    )
                    items.forEachIndexed { i, (label, icon) ->
                        NavigationBarItem(
                            selected = tab == i,
                            onClick = { tab = i; if (i == 2) { permStep = null; permFlow = false } },
                            icon = { Icon(icon, contentDescription = null) },
                            label = { Text(label, fontSize = 12.sp) }
                        )
                    }
                }
            }
        ) { padding ->
            Column(Modifier.padding(padding)) {
                when (tab) {
                    0 -> {
                        val h = home
                        val left = ((10 * 60_000L - (System.currentTimeMillis() - prefs.getLong("screen_sharing_since", 0L))) / 60_000L)
                            .toInt().coerceIn(0, 10)
                        val required = steps.filter { !it.optional && it.unsupported == null }
                        val next = missingRequired(steps).firstOrNull()
                        HomeScreen(
                            ui = HomeUi(
                                connected = isConnected(),
                                lastContact = prefs.getLong("last_server_ok_at", 0L).takeIf { it > 0 }?.let { fmtClock(it) },
                                controller = prefs.getString("controller_email", null),
                                sharingNow = sharing, sharingMinutesLeft = left,
                                setupDone = required.count { it.done }, setupTotal = required.size,
                                nextStep = next?.title, updateVersion = updateVersion,
                                todaySeconds = h?.today ?: 0, yesterdaySeconds = h?.yesterday ?: 0,
                                unlocks = h?.unlocks ?: 0, blockedToday = h?.blocked ?: 0,
                                hasUsageAccess = hasUsageAccess(),
                                restrictions = h?.restrictions ?: emptyList(),
                                recent = cmdLog().takeLast(3).reversed()
                            ),
                            onStopSharing = ::stopSharing,
                            onContinueSetup = { tab = 2; permFlow = true; permStep = null },
                            onOpenUsage = { tab = 1 },
                            onFixUsage = { openUsageAccess() },
                            onOpenLog = { tab = 3; showLog = true },
                            onOpenTools = {
                                startActivity(Intent(this@MainActivity, com.controlme.agent.ui.ToolsActivity::class.java))
                            },
                            onOpenFitness = {
                                startActivity(Intent(this@MainActivity, com.controlme.agent.ui.ToolsActivity::class.java)
                                    .putExtra(com.controlme.agent.ui.ToolsActivity.EXTRA_PAGE, "fitness"))
                            },
                            onUpdate = {
                                startActivity(Intent(Intent.ACTION_VIEW, android.net.Uri.parse(
                                    "https://github.com/fatmakhaled5445-glitch/controlme/releases/latest/download/controlme.apk")))
                            },
                            onDismissUpdate = {
                                prefs.edit().putString("update_dismissed_version", updateVersion).apply()
                                updateVersion = null
                            }
                        )
                    }
                    1 -> UsageScreen(
                        hasAccess = hasUsageAccess(), days = days,
                        uploadedAt = prefs.getLong("usage_uploaded_at", 0L).takeIf { it > 0 }?.let { fmtClock(it) },
                        onGrantAccess = { openUsageAccess() }
                    )
                    2 -> {
                        val justDone = rememberJustDone(steps)
                        // A step opened from the list stays until it is done,
                        // then the walk-through continues with the next one.
                        val forced = permStep?.takeIf { it in steps.indices && !steps[it].done }
                        val auto = steps.indexOfFirst { !it.optional && !it.done && it.unsupported == null }
                        val current = forced ?: if (permFlow) auto else -1
                        if (current == -1) {
                            SetupChecklist(steps,
                                onOpen = { permStep = it; permFlow = true },
                                onContinue = { permFlow = true; permStep = null })
                        } else {
                            SetupStepScreen(
                                steps = steps, current = current, justDone = justDone, inFirstRun = false,
                                onAction = ::doStep,
                                onSkip = { permStep = null; permFlow = false },
                                onDecline = { declineStep(it); permStep = null; permFlow = false },
                                onBackToList = { permStep = null; permFlow = false },
                                helpSlot = { RestrictedSettingsHelp(it) }
                            )
                        }
                    }
                    else -> SettingsScreen(
                        ui = SettingsUi(
                            consent = consent,
                            consentSynced = prefs.getString("screen_consent_synced_state", null) ==
                                "$consent|${consent && prefs.getBoolean("screen_remote_input", false)}",
                            remoteInput = prefs.getBoolean("screen_remote_input", false),
                            sharingNow = sharing,
                            lastFrame = prefs.getLong("screen_last_frame_at", 0L).takeIf { it > 0 }?.let { fmtClock(it) },
                            screenError = prefs.getString("screen_last_error", null),
                            screenSupported = Build.VERSION.SDK_INT >= 30,
                            accessibilityOn = isAccessibilityOn(),
                            overlayOn = Settings.canDrawOverlays(this@MainActivity),
                            controller = prefs.getString("controller_email", null),
                            version = runCatching { packageManager.getPackageInfo(packageName, 0).versionName }.getOrNull() ?: "?",
                            log = cmdLog().reversed()
                        ),
                        showLog = showLog,
                        currentTheme = themeId,
                        onTheme = ::setTheme,
                        onConsent = ::setConsent,
                        onRemoteInput = ::setRemoteInputConsent,
                        onStopSharing = ::stopSharing,
                        onAccessOff = { AppBlocker.instance?.turnOff(); tick++ },
                        onAccessOn = { openSettings(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) },
                        onToggleLog = { showLog = !showLog },
                        onShowApps = { apps = if (apps.isEmpty()) executor.installedApps().sortedBy { it.label } else emptyList() },
                        onUnlink = { confirmUnlink = true },
                        onOpenAccount = { showAccount = true },
                        accountSignedIn = account.signedIn,
                        accountEmail = account.email,
                        appsSlot = {
                            apps.forEach { app ->
                                Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                                    Text(app.label, modifier = Modifier.weight(1f), fontSize = 14.sp)
                                    Text(if (app.isBlocked) "مقفول" else "مفتوح", fontSize = 13.sp, fontWeight = FontWeight.SemiBold,
                                        color = if (app.isBlocked) LocalStatus.current.bad else LocalStatus.current.ok)
                                }
                            }
                        }
                    )
                }
            }
        }
        if (confirmUnlink) {
            AlertDialog(
                onDismissRequest = { confirmUnlink = false },
                title = { Text("فصل الجهاز؟") },
                text = { Text("الجهاز هيبطّل يستقبل أوامر فورًا، والقفل والحدود هتتشال. تقدر تربطه تاني في أي وقت بكود جديد.") },
                confirmButton = {
                    TextButton(onClick = {
                        DeviceTokenStore.clear(this@MainActivity)
                        executor.clearAll()
                        prefs.edit().putBoolean("screen_share_consent", false)
                            .putBoolean("screen_remote_input", false)
                            .putBoolean("screen_sharing", false)
                            .remove("screen_consent_synced_state")
                            .remove("usage_final_days").remove("usage_upload_attempt_at")
                            .remove("usage_uploaded_at").remove("icons_uploaded").apply()
                        stopService(Intent(this@MainActivity, CommandService::class.java))
                        confirmUnlink = false
                        onUnlinked()
                    }) { Text("فصل الجهاز", color = LocalStatus.current.bad) }
                },
                dismissButton = { TextButton(onClick = { confirmUnlink = false }) { Text("إلغاء") } }
            )
        }
    }

    // =================================================================
    // Data for the screens (read on a background thread)
    // =================================================================

    private data class HomeData(
        val today: Long, val yesterday: Long, val unlocks: Int, val blocked: Int,
        val restrictions: List<RestrictionUi>
    )

    private fun loadHome(): HomeData {
        val today = UsageTracker.snapshot(this)
        val yesterday = UsageTracker.snapshotFor(this, 1)
        val clock = SimpleDateFormat("h:mm a", arLocale)
        val restrictions = runCatching { executor.activeRestrictions() }.getOrDefault(emptyList()).map { r ->
            when (r.kind) {
                "temp" -> RestrictionUi(r.label, "لحد ${clock.format(Date(r.untilMs))}", Tone.Warn)
                "limit" -> RestrictionUi(r.label, "خلص حده (${r.limitMinutes} د)", Tone.Bad)
                "rule" -> RestrictionUi(r.label, "مواعيد", Tone.Brand)
                else -> RestrictionUi(r.label, "مقفول", Tone.Bad)
            }
        }
        return HomeData(
            today = today.seconds.values.sum(), yesterday = yesterday.seconds.values.sum(),
            unlocks = today.unlocks, blocked = UsageTracker.blockedToday(this).values.sum(),
            restrictions = restrictions
        )
    }

    private fun loadDays(): List<DayUi> {
        val limits = executor.usageLimits().associate { it.appKey to it.dailyMinutes }
        val clock = SimpleDateFormat("h:mm a", arLocale)
        val weekday = SimpleDateFormat("EEE", arLocale)
        return (0 until 7).map { ago ->
            val snap = UsageTracker.snapshotFor(this, ago)
            val apps = UsageTracker.appsOf(this, snap).map { a ->
                val cat = AppCategories.of(this, a.pkg)
                AppRowUi(a.pkg, a.label, a.seconds, a.opens, cat.label, cat in AppCategories.DISTRACTING,
                    if (ago == 0) limits[a.pkg] else null)
            }
            val cal = Calendar.getInstance().apply { add(Calendar.DAY_OF_YEAR, -ago) }
            DayUi(
                label = when (ago) { 0 -> "النهارده"; 1 -> "امبارح"; else -> weekday.format(cal.time) },
                short = if (ago == 0) "النهارده" else weekday.format(cal.time),
                totalSeconds = snap.seconds.values.sum(),
                unlocks = snap.unlocks, screenOns = snap.screenOns,
                firstUse = snap.firstUseMs.takeIf { it > 0 }?.let { clock.format(Date(it)) },
                lastUse = snap.lastUseMs.takeIf { it > 0 }?.let { clock.format(Date(it)) },
                hourly = snap.hourly,
                apps = apps,
                blocked = UsageTracker.blockedOn(this, UsageTracker.dayString(ago)).values.sum()
            )
        }
    }

    private fun isConnected(): Boolean {
        val lastOk = prefs.getLong("last_server_ok_at", 0L)
        return lastOk > 0 && System.currentTimeMillis() - lastOk < 120_000L
    }

    private fun fmtClock(ms: Long): String {
        val sameDay = android.text.format.DateUtils.isToday(ms)
        return SimpleDateFormat(if (sameDay) "h:mm a" else "d/M h:mm a", arLocale).format(Date(ms))
    }

    // =================================================================
    // Helpers
    // =================================================================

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
        "STOP_SCREEN_SHARE" -> "إيقاف مشاركة الشاشة"
        "GET_USAGE" -> "إحصائيات الاستخدام"
        else -> type
    }

    /** Technical error codes → one plain sentence for the device owner. */
    private fun friendlyError(e: String?): String? = when {
        e == null -> null
        e.contains("ENFORCEMENT_UNAVAILABLE") && e.contains("capture") -> "تصوير الشاشة ما اشتغلش"
        e.contains("ENFORCEMENT_UNAVAILABLE") || e.contains("Accessibility") -> "محتاج «إمكانية الوصول»"
        e.contains("Device Admin", true) || e.contains("admin", true) -> "محتاج «قفل الشاشة عن بُعد»"
        e.contains("denied", true) || e.contains("consent", true) -> "مشاركة الشاشة مقفولة من هنا"
        e.contains("NOT_SUPPORTED") -> "مش مدعوم على الموبايل"
        e.contains("expired", true) -> "الأمر وصل متأخر"
        else -> "ما اتنفذش"
    }

    private fun cmdLog(): List<LogUi> {
        val fmt = SimpleDateFormat("d/M h:mm a", arLocale)
        return runCatching {
            val arr = JSONArray(prefs.getString("cmd_log", "[]"))
            (0 until arr.length()).map {
                val o = arr.getJSONObject(it)
                LogUi(
                    title = cmdLabel(o.optString("type")),
                    ok = o.optBoolean("ok"),
                    time = fmt.format(Date(o.optLong("time"))),
                    error = friendlyError(if (o.has("error")) o.optString("error") else null)
                )
            }
        }.getOrDefault(emptyList())
    }

    /** Open the system "activate device admin" screen. Some OEMs
     * silently swallow ACTION_ADD_DEVICE_ADMIN, so fall back to the
     * security settings list (Device admin apps) instead of a dead tap. */
    private fun openDeviceAdmin() {
        val direct = Intent(DevicePolicyManager.ACTION_ADD_DEVICE_ADMIN).apply {
            putExtra(DevicePolicyManager.EXTRA_DEVICE_ADMIN, DeviceAdminReceiver.component(this@MainActivity))
            putExtra(
                DevicePolicyManager.EXTRA_ADD_EXPLANATION,
                "$APP_NAME بيستخدم ده لقفل الشاشة بس لما يوصل أمر قفل. تقدر تلغيه في أي وقت."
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
            if (opened) "دوّر على «تطبيقات مشرف الجهاز» وفعّل $APP_NAME" else "افتح الإعدادات ← الأمان ← تطبيقات مشرف الجهاز وفعّل $APP_NAME",
            android.widget.Toast.LENGTH_LONG
        ).show()
    }

    private fun isBatteryExempt(): Boolean {
        val pm = getSystemService(Context.POWER_SERVICE) as android.os.PowerManager
        return pm.isIgnoringBatteryOptimizations(packageName)
    }

    private fun openAppDetails() {
        runCatching {
            startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                android.net.Uri.parse("package:$packageName")))
        }
    }

    private fun openBatteryExemption() {
        val direct = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
            android.net.Uri.parse("package:$packageName"))
        if (runCatching { startActivity(direct) }.isFailure) {
            runCatching { startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)) }
                .onFailure { openAppDetails() }
        }
    }

    /** Best-effort jump to the maker's "autostart" screen; falls back to
     *  the app's details page. Cannot be detected as done. */
    private fun openAutostart() {
        val candidates = listOf(
            "com.miui.securitycenter" to "com.miui.permcenter.autostart.AutoStartManagementActivity",
            "com.coloros.safecenter" to "com.coloros.safecenter.permission.startup.StartupAppListActivity",
            "com.oppo.safe" to "com.oppo.safe.permission.startup.StartupAppListActivity",
            "com.vivo.permissionmanager" to "com.vivo.permissionmanager.activity.BgStartUpManagerActivity",
            "com.huawei.systemmanager" to "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity"
        )
        for ((pkg, cls) in candidates) {
            if (runCatching { startActivity(Intent().setClassName(pkg, cls)) }.isSuccess) return
        }
        openAppDetails()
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

    private fun hasUsageAccess(): Boolean = UsageTracker.hasAccess(this)
}
