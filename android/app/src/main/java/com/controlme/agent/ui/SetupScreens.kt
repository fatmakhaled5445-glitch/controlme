package com.controlme.agent.ui

import android.graphics.Bitmap
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Build
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.DateRange
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Done
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Phone
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.controlme.agent.R

/** Name shown everywhere in the device app. */
const val APP_NAME = "محاميحو للإنتاجية"

// ---------------------------------------------------------------------------
// Permission steps — one list, always in the same order
// ---------------------------------------------------------------------------

enum class StepKind {
    /** Opens a system Settings screen; done is detected automatically. */
    SETTINGS,
    /** A yes/no choice inside the app (screen sharing). */
    CONSENT,
    /** A system pop-up the app can ask for directly (notifications). */
    RUNTIME,
    /** Cannot be detected (maker autostart): the user confirms. */
    CONFIRM
}

data class SetupStep(
    val key: String,
    val title: String,
    val why: String,
    val howTo: List<String>,
    val button: String,
    val done: Boolean,
    val optional: Boolean,
    val kind: StepKind,
    val icon: ImageVector,
    /** Shown instead of the button when this phone cannot do the step. */
    val unsupported: String? = null
)

/** Shared app mark: the avatar bust on the brand gradient. */
@Composable
fun AppMark(size: Dp = 56.dp) {
    Box(
        Modifier.size(size).clip(CircleShape)
            .background(Brush.verticalGradient(listOf(Color(0xFF312E81), Color(0xFF6366F1)))),
        contentAlignment = Alignment.BottomCenter
    ) {
        Image(
            painterResource(R.mipmap.ic_launcher_foreground), contentDescription = null,
            modifier = Modifier.size(size * 1.25f)
        )
    }
}

@Composable
private fun ScreenColumn(content: @Composable () -> Unit) {
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState(LocalInitialScroll.current)).padding(horizontal = 20.dp, vertical = 18.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) { content() }
}

/** "1 ربط · 2 موافقة · 3 الصلاحيات" header used by the first-run flow. */
@Composable
fun FlowHeader(phase: Int) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        AppMark(44.dp)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(APP_NAME, style = MaterialTheme.typography.titleLarge)
            Muted("إعداد الجهاز لأول مرة", size = 13)
        }
    }
    val names = listOf("ربط", "موافقة", "الصلاحيات")
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        names.forEachIndexed { i, n ->
            val active = i <= phase
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Box(
                    Modifier.fillMaxWidth().height(5.dp).clip(CircleShape)
                        .background(if (active) MaterialTheme.colorScheme.primary else LocalStatus.current.track)
                )
                Text("${i + 1}. $n", fontSize = 12.sp,
                    fontWeight = if (i == phase) FontWeight.Bold else FontWeight.Normal,
                    color = if (active) MaterialTheme.colorScheme.onBackground else LocalStatus.current.muted)
            }
        }
    }
}

// ---------------------------------------------------------------------------
// 1) Pairing code
// ---------------------------------------------------------------------------

@Composable
fun PairCodeScreen(
    code: String?,
    qr: Bitmap?,
    secondsLeft: Int,
    error: String,
    onNewCode: () -> Unit,
    pasteSlot: @Composable () -> Unit
) {
    var showPaste by remember { mutableStateOf(false) }
    ScreenColumn {
        FlowHeader(0)
        AppCard(padding = 20.dp) {
            Text("اربط الجهاز ده بلوحة التحكم", style = MaterialTheme.typography.titleLarge)
            Muted("على اللوحة: «الأجهزة» ← «ربط جهاز جديد»، واكتب الكود ده أو امسح الـ QR.")
            Spacer(Modifier.height(4.dp))
            if (code != null) {
                Box(
                    Modifier.fillMaxWidth().clip(MaterialTheme.shapes.medium)
                        .background(MaterialTheme.colorScheme.secondaryContainer).padding(vertical = 18.dp),
                    contentAlignment = Alignment.Center
                ) {
                    // Digits read left-to-right even inside an RTL screen.
                    Text(
                        "\u2066" + code.chunked(3).joinToString("  ") + "\u2069",
                        fontSize = 42.sp, fontWeight = FontWeight.Bold, letterSpacing = 4.sp,
                        color = MaterialTheme.colorScheme.onSecondaryContainer
                    )
                }
                qr?.let {
                    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                        Image(it.asImageBitmap(), contentDescription = "QR للكود",
                            modifier = Modifier.size(190.dp).clip(MaterialTheme.shapes.small)
                                .border(1.dp, LocalStatus.current.line, MaterialTheme.shapes.small))
                    }
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Muted(
                        if (secondsLeft > 0) "بيتجدد لوحده خلال %d:%02d".format(secondsLeft / 60, secondsLeft % 60)
                        else "بيتجدد دلوقتي…",
                        modifier = Modifier.weight(1f), size = 13
                    )
                    TextButton(onClick = onNewCode) {
                        Icon(Icons.Filled.Refresh, null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(4.dp)); Text("كود جديد")
                    }
                }
            } else if (error.isEmpty()) {
                Muted("بنجهّز الكود…")
            }
            if (error.isNotEmpty()) {
                Notice(error, Tone.Bad)
                SecondaryButton("جرّب تاني", onClick = onNewCode)
            }
        }
        AppCard {
            Row(verticalAlignment = Alignment.CenterVertically) {
                IconBadge(Icons.Filled.Lock, Tone.Brand, 36.dp)
                Spacer(Modifier.width(10.dp))
                Muted("مفيش حاجة هتحصل من غير موافقتك. بعد ما الكود يتكتب هيظهرلك مين اللي عايز يربط، وإنت اللي تقرر.",
                    modifier = Modifier.weight(1f), size = 13)
            }
        }
        TextButton(onClick = { showPaste = !showPaste }) { Text("عندي توكن جاهز (متقدم)") }
        if (showPaste) pasteSlot()
    }
}

// ---------------------------------------------------------------------------
// 2) On-device approval
// ---------------------------------------------------------------------------

@Composable
fun ApproveScreen(
    controller: String?,
    deviceName: String?,
    busy: Boolean,
    error: String,
    onApprove: () -> Unit,
    onReject: () -> Unit
) {
    ScreenColumn {
        FlowHeader(1)
        AppCard(padding = 20.dp) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                IconBadge(Icons.Filled.Person, Tone.Brand)
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f)) {
                    Text("طلب ربط جديد", style = MaterialTheme.typography.titleLarge)
                    Muted(controller ?: "حساب على لوحة التحكم", size = 14)
                }
            }
            if (deviceName != null) Muted("هيظهر الجهاز عنده باسم «$deviceName».")
        }
        AppCard {
            Text("لو وافقت، الحساب ده هيقدر:", fontWeight = FontWeight.SemiBold)
            Bullet(true, "يقفل ويفتح تطبيقات، ويحط حدود وقت يومية")
            Bullet(true, "يشوف أرقام الاستخدام (دقايق كل تطبيق — أرقام بس)")
            Bullet(true, "يقفل الشاشة — لو فعّلت «قفل الشاشة عن بُعد»")
            Bullet(true, "يشوف الشاشة — بس لو إنت سمحت بده في خطوة لوحدها، وتقدر توقفه في أي وقت")
            Spacer(Modifier.height(2.dp))
            Text("ومش هيقدر:", fontWeight = FontWeight.SemiBold)
            Bullet(false, "يقرا رسايلك أو يشوف صورك وملفاتك")
            Bullet(false, "يعمل أي حاجة من غير ما تظهر هنا في السجل")
        }
        if (error.isNotEmpty()) Notice(error, Tone.Bad)
        PrimaryButton(if (busy) "جارٍ الربط…" else "موافقة — اربط الجهاز", enabled = !busy, onClick = onApprove)
        SecondaryButton("رفض", color = LocalStatus.current.bad, onClick = onReject)
        Muted("تقدر تفصل الربط في أي وقت من «الإعدادات».", size = 13, align = TextAlign.Center,
            modifier = Modifier.fillMaxWidth())
    }
}

@Composable
private fun Bullet(yes: Boolean, text: String) {
    val s = LocalStatus.current
    Row(verticalAlignment = Alignment.Top) {
        Icon(if (yes) Icons.Filled.Done else Icons.Filled.Close, null,
            tint = if (yes) s.ok else s.bad, modifier = Modifier.size(18.dp).padding(top = 3.dp))
        Spacer(Modifier.width(8.dp))
        Text(text, fontSize = 14.sp, lineHeight = 21.sp)
    }
}

@Composable
fun Notice(text: String, tone: Tone, modifier: Modifier = Modifier) {
    val (fg, bg) = toneColors(tone)
    Row(
        modifier.fillMaxWidth().clip(MaterialTheme.shapes.small).background(bg).padding(12.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Icon(
            when (tone) { Tone.Ok -> Icons.Filled.CheckCircle; Tone.Bad, Tone.Warn -> Icons.Filled.Warning; else -> Icons.Filled.Info },
            null, tint = fg, modifier = Modifier.size(20.dp)
        )
        Spacer(Modifier.width(8.dp))
        Text(text, color = fg, fontSize = 14.sp, lineHeight = 20.sp)
    }
}

// ---------------------------------------------------------------------------
// 3) Permissions, one after another
// ---------------------------------------------------------------------------

/**
 * One step on screen at a time. The big button does the step (opens the
 * exact Settings page, shows the system pop-up, or records the choice);
 * when the user comes back the app re-checks and moves on by itself.
 */
@Composable
fun SetupStepScreen(
    steps: List<SetupStep>,
    current: Int,
    justDone: String?,
    inFirstRun: Boolean,
    onAction: (SetupStep) -> Unit,
    onSkip: (SetupStep) -> Unit,
    onDecline: (SetupStep) -> Unit,
    onBackToList: (() -> Unit)?,
    helpSlot: @Composable (SetupStep) -> Unit
) {
    val step = steps[current]
    val doneCount = steps.count { it.done }
    ScreenColumn {
        if (inFirstRun) FlowHeader(2)
        else Row(verticalAlignment = Alignment.CenterVertically) {
            Text("تفعيل الحماية", style = MaterialTheme.typography.titleLarge, modifier = Modifier.weight(1f))
            if (onBackToList != null) TextButton(onClick = onBackToList) { Text("كل الخطوات") }
        }
        if (justDone != null) Notice("تمام! «$justDone» اتفعّلت ✓", Tone.Ok)
        AppCard(padding = 20.dp) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("الخطوة ${current + 1} من ${steps.size}", color = MaterialTheme.colorScheme.primary,
                    fontWeight = FontWeight.Bold, fontSize = 14.sp, modifier = Modifier.weight(1f))
                if (step.optional) Pill("اختياري", Tone.Neutral) else Pill("مطلوبة", Tone.Warn)
            }
            StepDots(steps.size, doneCount, current)
            Spacer(Modifier.height(6.dp))
            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) { IconBadge(step.icon, Tone.Brand, 72.dp) }
            Text(step.title, style = MaterialTheme.typography.headlineSmall, textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth())
            Muted(step.why, size = 15, align = TextAlign.Center, modifier = Modifier.fillMaxWidth())
            if (step.howTo.isNotEmpty() && step.unsupported == null && !step.done) {
                Column(
                    Modifier.fillMaxWidth().clip(MaterialTheme.shapes.small)
                        .background(MaterialTheme.colorScheme.surfaceVariant).padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    step.howTo.forEachIndexed { i, line ->
                        Row(verticalAlignment = Alignment.Top) {
                            Box(Modifier.size(22.dp).clip(CircleShape).background(MaterialTheme.colorScheme.primary),
                                contentAlignment = Alignment.Center) {
                                Text("${i + 1}", color = MaterialTheme.colorScheme.onPrimary, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                            }
                            Spacer(Modifier.width(10.dp))
                            Text(line, fontSize = 14.sp, lineHeight = 21.sp, modifier = Modifier.weight(1f))
                        }
                    }
                }
            }
            when {
                step.done -> Notice("مفعّلة ✓", Tone.Ok)
                step.unsupported != null -> {
                    Notice(step.unsupported, Tone.Neutral)
                    PrimaryButton("كمّل", onClick = { onSkip(step) })
                }
                step.kind == StepKind.CONSENT -> {
                    PrimaryButton(step.button, onClick = { onAction(step) })
                    SecondaryButton("مش دلوقتي", onClick = { onDecline(step) })
                }
                step.kind == StepKind.CONFIRM -> {
                    PrimaryButton(step.button, onClick = { onAction(step) })
                    SecondaryButton("تم، فعّلته", onClick = { onDecline(step) })
                }
                else -> PrimaryButton(step.button, onClick = { onAction(step) })
            }
            if (step.kind == StepKind.SETTINGS && !step.done && step.unsupported == null) {
                Muted("ارجع هنا بعد التفعيل — هنعرف لوحدنا ونكمّل.", size = 13, align = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth())
            }
        }
        helpSlot(step)
        if (!step.done && step.kind != StepKind.CONSENT && step.kind != StepKind.CONFIRM && step.unsupported == null) {
            TextButton(onClick = { onSkip(step) }, modifier = Modifier.fillMaxWidth()) {
                Text(if (step.optional) "تخطي الخطوة دي" else "تخطي دلوقتي — هفعّلها بعدين",
                    color = LocalStatus.current.muted)
            }
        }
    }
}

/** All steps with ticks; tapping a row jumps to that step. */
@Composable
fun SetupChecklist(steps: List<SetupStep>, onOpen: (Int) -> Unit, onContinue: () -> Unit) {
    // Only required steps decide "ناقص". Optional ones stay listed (tap to
    // turn on any time) but never turn the header into a reminder.
    val required = steps.filter { !it.optional && it.unsupported == null }
    val done = required.count { it.done }
    val next = steps.indexOfFirst { !it.optional && !it.done && it.unsupported == null }
    ScreenColumn {
        Text("الصلاحيات", style = MaterialTheme.typography.headlineSmall)
        AppCard(padding = 18.dp) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                IconBadge(if (next == -1) Icons.Filled.CheckCircle else Icons.Filled.Settings,
                    if (next == -1) Tone.Ok else Tone.Warn)
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f)) {
                    Text(if (next == -1) "كل حاجة شغالة" else "فاضل ${required.size - done} من ${required.size}",
                        style = MaterialTheme.typography.titleLarge)
                    Muted(if (next == -1) "الجهاز محمي والأوامر بتتنفذ." else "الخطوة الجاية: ${steps[next].title}", size = 14)
                }
            }
            Bar(if (required.isEmpty()) 1f else done.toFloat() / required.size)
            if (next != -1) PrimaryButton("كمّل الإعداد", onClick = onContinue)
        }
        AppCard(padding = 8.dp) {
            steps.forEachIndexed { i, st ->
                CheckRow(i, st.title, st.unsupported ?: st.why, st.done || st.unsupported != null, st.optional,
                    onClick = if (st.unsupported == null) ({ onOpen(i) }) else null)
            }
        }
        Muted("الأندرويد مش بيسمح لأي تطبيق يفعّل الحاجات دي لوحده — إنت اللي بتدوس. إحنا بس بنوديك للشاشة الصح.", size = 13)
    }
}

@Composable
fun SetupDoneScreen(skipped: Int, onStart: () -> Unit) {
    ScreenColumn {
        FlowHeader(2)
        Spacer(Modifier.height(30.dp))
        Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) { IconBadge(Icons.Filled.Star, Tone.Ok, 88.dp) }
        Text("الجهاز جاهز", style = MaterialTheme.typography.headlineSmall, textAlign = TextAlign.Center,
            modifier = Modifier.fillMaxWidth())
        Muted(
            if (skipped == 0) "كل الصلاحيات اتفعّلت. الأوامر هتوصل لوحدها طول ما النت شغال."
            else "اتربط الجهاز. فيه $skipped خطوة اتخطيتها — تقدر تكمّلها في أي وقت من تاب «الصلاحيات».",
            size = 15, align = TextAlign.Center, modifier = Modifier.fillMaxWidth()
        )
        Spacer(Modifier.height(8.dp))
        PrimaryButton("ابدأ", onClick = onStart)
    }
}

/** The token paste fallback (advanced). */
@Composable
fun PasteTokenCard(onSubmit: (String) -> String?) {
    var token by remember { mutableStateOf("") }
    var error by remember { mutableStateOf("") }
    AppCard {
        Muted("الصق التوكن اللي عملته من اللوحة (الإعدادات ← متقدم):")
        OutlinedTextField(value = token, onValueChange = { token = it }, singleLine = true,
            label = { Text("التوكن (cm_live_…)") }, modifier = Modifier.fillMaxWidth())
        if (error.isNotEmpty()) Notice(error, Tone.Bad)
        PrimaryButton("ربط بالتوكن", onClick = { error = onSubmit(token.trim()) ?: "" })
    }
}

/** Icons for the steps (kept here so MainActivity stays about wiring). */
object StepIcons {
    val usage = Icons.Filled.DateRange
    val access = Icons.Filled.Lock
    val overlay = Icons.Filled.Done
    val notify = Icons.Filled.Notifications
    val admin = Icons.Filled.Phone
    val battery = Icons.Filled.Build
    val autostart = Icons.Filled.Refresh
    val screen = Icons.Filled.Share
}
