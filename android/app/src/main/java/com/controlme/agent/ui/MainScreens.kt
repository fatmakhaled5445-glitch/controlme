package com.controlme.agent.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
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
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

// ---------------------------------------------------------------------------
// Plain data the screens draw (filled by MainActivity, or by tests)
// ---------------------------------------------------------------------------

data class RestrictionUi(val label: String, val reason: String, val tone: Tone)
data class LogUi(val title: String, val ok: Boolean, val time: String, val error: String? = null)

data class HomeUi(
    val connected: Boolean,
    val lastContact: String?,
    val controller: String?,
    val sharingNow: Boolean,
    val sharingMinutesLeft: Int,
    val setupDone: Int,
    val setupTotal: Int,
    val nextStep: String?,
    val updateVersion: String?,
    val todaySeconds: Long,
    val yesterdaySeconds: Long,
    val unlocks: Int,
    val blockedToday: Int,
    val hasUsageAccess: Boolean,
    val restrictions: List<RestrictionUi>,
    val recent: List<LogUi>
)

data class AppRowUi(
    val pkg: String,
    val label: String,
    val seconds: Long,
    val opens: Int,
    val category: String,
    val distracting: Boolean,
    val limitMinutes: Int? = null
)

data class DayUi(
    val label: String,          // "النهارده", "امبارح", "الاتنين"…
    val short: String,          // under the week bar
    val totalSeconds: Long,
    val unlocks: Int,
    val screenOns: Int,
    val firstUse: String?,
    val lastUse: String?,
    val hourly: List<Int>,      // 24 values, seconds
    val apps: List<AppRowUi>,
    val blocked: Int
)

data class SettingsUi(
    val consent: Boolean,
    val consentSynced: Boolean,
    val remoteInput: Boolean,
    val sharingNow: Boolean,
    val lastFrame: String?,
    val screenError: String?,
    val screenSupported: Boolean,
    val accessibilityOn: Boolean,
    val overlayOn: Boolean,
    val controller: String?,
    val version: String,
    val log: List<LogUi>
)

fun fmtDur(sec: Long): String {
    val h = sec / 3600; val m = (sec % 3600) / 60
    return when {
        h > 0 && m > 0 -> "$h س $m د"
        h > 0 -> "$h س"
        sec in 1..59 -> "أقل من دقيقة"
        else -> "$m د"
    }
}

private fun hourName(h: Int): String {
    val twelve = if (h % 12 == 0) 12 else h % 12
    val part = when (h) {
        in 0..4 -> "بالليل"; in 5..11 -> "الصبح"; in 12..14 -> "الضهر"; in 15..17 -> "العصر"; else -> "بالليل"
    }
    return "$twelve $part"
}

@Composable
private fun Page(content: @Composable () -> Unit) {
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState(LocalInitialScroll.current)).padding(horizontal = 16.dp, vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) { content() }
}

// ---------------------------------------------------------------------------
// Home
// ---------------------------------------------------------------------------

@Composable
fun HomeScreen(
    ui: HomeUi,
    onStopSharing: () -> Unit,
    onContinueSetup: () -> Unit,
    onOpenUsage: () -> Unit,
    onFixUsage: () -> Unit = onOpenUsage,
    onOpenLog: () -> Unit,
    onOpenTools: () -> Unit,
    onOpenFitness: () -> Unit = onOpenTools,
    onUpdate: () -> Unit,
    onDismissUpdate: () -> Unit
) {
    Page {
        Row(verticalAlignment = Alignment.CenterVertically) {
            AppMark(46.dp)
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text(APP_NAME, style = MaterialTheme.typography.titleLarge)
                Muted(ui.controller?.let { "مربوط بـ $it" } ?: "مربوط بلوحة التحكم", size = 13)
            }
            if (ui.connected) Pill("متصل", Tone.Ok) else Pill("مش متصل", Tone.Bad)
        }

        if (!ui.hasUsageAccess) {
            AppCard {
                Notice("حساب الاستخدام واقف. مفيش أرقام بتتسجل لحد ما تفعّل «بيانات الاستخدام».", Tone.Bad)
                PrimaryButton("فعّلها دلوقتي", onClick = onFixUsage)
            }
        }

        // The full console inside the app: link devices, see each device's
        // usage, plus the personal tools. Opens the web dashboard (sign in
        // with your own account) in a WebView.
        AppCard(onClick = onOpenTools) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                IconBadge(Icons.Filled.Star, Tone.Brand, 40.dp)
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f)) {
                    Text("لوحتي وأجهزتي", style = MaterialTheme.typography.titleMedium)
                    Muted("اربطي أجهزتك، شوفي استخدام كل جهاز، ومهامك وتمارينك — كله جوه التطبيق.", size = 13)
                }
            }
            PrimaryButton("افتحي اللوحة", onClick = onOpenTools)
        }

        // Fitness & nutrition — opens the same section straight away, already
        // signed in with the owner account.
        AppCard(onClick = onOpenFitness) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                IconBadge(Icons.Filled.Star, Tone.Brand, 40.dp)
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f)) {
                    Text("اللياقة والتغذية", style = MaterialTheme.typography.titleMedium)
                    Muted("تمارينك، أكلك، وزنك وتقدّمك — كله جوه التطبيق.", size = 13)
                }
            }
            PrimaryButton("افتحي اللياقة والتغذية", onClick = onOpenFitness)
        }

        if (ui.sharingNow) {
            AppCard {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    IconBadge(Icons.Filled.Share, Tone.Bad, 40.dp)
                    Spacer(Modifier.width(10.dp))
                    Column(Modifier.weight(1f)) {
                        Text("الشاشة بتتشارك دلوقتي", fontWeight = FontWeight.Bold, color = LocalStatus.current.bad)
                        Muted("المتحكم شايف شاشتك. هتقف لوحدها خلال ${ui.sharingMinutesLeft} دقيقة.", size = 13)
                    }
                }
                SecondaryButton("إيقاف المشاركة فورًا", color = LocalStatus.current.bad, onClick = onStopSharing)
            }
        }

        // Connection status
        AppCard {
            Row(verticalAlignment = Alignment.CenterVertically) {
                IconBadge(if (ui.connected) Icons.Filled.CheckCircle else Icons.Filled.Warning,
                    if (ui.connected) Tone.Ok else Tone.Bad)
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f)) {
                    Text(if (ui.connected && !ui.hasUsageAccess) "متصل، بس مش بيحسب الاستخدام" else if (ui.connected) "كل حاجة شغالة" else "مش واصل للخادم", style = MaterialTheme.typography.titleMedium)
                    Muted(
                        if (ui.connected) "الأوامر والقواعد بتوصل للجهاز تلقائيًا."
                        else "اتأكد إن النت شغال. هنحاول تاني لوحدنا كل شوية.",
                        size = 13
                    )
                }
            }
            ui.lastContact?.let { Muted("آخر اتصال: $it", size = 12) }
        }

        if (ui.setupDone < ui.setupTotal) {
            AppCard(onClick = onContinueSetup) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("الإعداد ${ui.setupDone} من ${ui.setupTotal}", style = MaterialTheme.typography.titleMedium,
                        modifier = Modifier.weight(1f))
                    Pill("ناقص", Tone.Warn)
                }
                Bar(ui.setupDone.toFloat() / ui.setupTotal, color = LocalStatus.current.warn)
                Muted(ui.nextStep?.let { "الخطوة الجاية: $it" } ?: "", size = 13)
                PrimaryButton("كمّل الإعداد", onClick = onContinueSetup)
            }
        }

        ui.updateVersion?.let { v ->
            AppCard {
                Text("فيه إصدار جديد ($v)", fontWeight = FontWeight.Bold, color = LocalStatus.current.ok)
                Muted("فيه تحسينات وإصلاحات. التحديث بياخد دقيقة.", size = 13)
                PrimaryButton("تحديث دلوقتي", onClick = onUpdate)
                TextButton(onClick = onDismissUpdate) { Text("لسه بعدين") }
            }
        }

        SectionTitle("النهارده", action = { TextButton(onClick = onOpenUsage) { Text("التفاصيل") } })
        if (!ui.hasUsageAccess) {
            Notice("الأرقام محتاجة صلاحية «بيانات الاستخدام». فعّلها من تاب «الصلاحيات».", Tone.Warn)
        } else {
            val delta = if (ui.yesterdaySeconds > 0)
                ((ui.todaySeconds - ui.yesterdaySeconds) * 100 / ui.yesterdaySeconds).toInt() else null
            TileRow {
                StatTile("وقت الشاشة", fmtDur(ui.todaySeconds),
                    delta?.let { if (it >= 0) "▲ $it% عن امبارح" else "▼ ${-it}% عن امبارح" } ?: "—",
                    Modifier.weight(1f))
                StatTile("فتحت القفل", "${ui.unlocks}", "مرة", Modifier.weight(1f))
            }
            TileRow {
                StatTile("تشتيت اتمنع", "${ui.blockedToday}", "محاولة فتح تطبيق مقفول", Modifier.weight(1f),
                    tone = if (ui.blockedToday > 0) Tone.Warn else null)
                StatTile("التطبيقات المقفولة", "${ui.restrictions.size}", "دلوقتي", Modifier.weight(1f))
            }
        }

        SectionTitle("المقفول دلوقتي")
        if (ui.restrictions.isEmpty()) {
            AppCard { Muted("مفيش تطبيقات مقفولة دلوقتي.") }
        } else {
            AppCard(padding = 6.dp) {
                ui.restrictions.forEach { r ->
                    Row(Modifier.fillMaxWidth().padding(10.dp), verticalAlignment = Alignment.CenterVertically) {
                        IconBadge(Icons.Filled.Lock, r.tone, 34.dp)
                        Spacer(Modifier.width(10.dp))
                        Text(r.label, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f),
                            maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Pill(r.reason, r.tone)
                    }
                }
            }
        }

        SectionTitle("آخر الأوامر", action = { TextButton(onClick = onOpenLog) { Text("السجل كله") } })
        AppCard(padding = 6.dp) {
            if (ui.recent.isEmpty()) Muted("لسه مفيش أوامر وصلت.", modifier = Modifier.padding(10.dp))
            ui.recent.forEach { LogRow(it) }
        }
    }
}

@Composable
fun LogRow(l: LogUi) {
    val s = LocalStatus.current
    Row(Modifier.fillMaxWidth().padding(10.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(8.dp).clip(CircleShape).background(if (l.ok) s.ok else s.bad))
        Spacer(Modifier.width(10.dp))
        Column(Modifier.weight(1f)) {
            Text(l.title, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
            if (!l.ok && l.error != null) Muted(l.error, size = 12)
        }
        Muted(l.time, size = 12)
    }
}

// ---------------------------------------------------------------------------
// My usage (analytics for the device owner)
// ---------------------------------------------------------------------------

/** [days]: index 0 = today, 1 = yesterday … up to 6. */
@Composable
fun UsageScreen(
    hasAccess: Boolean,
    days: List<DayUi>,
    uploadedAt: String?,
    onGrantAccess: () -> Unit
) {
    var sel by remember { mutableStateOf(0) } // 0 today, 1 yesterday, 2 week
    Page {
        Text("استخدامي", style = MaterialTheme.typography.headlineSmall)
        if (!hasAccess) {
            AppCard {
                Notice("محتاجين صلاحية «بيانات الاستخدام» عشان نعرض الأرقام.", Tone.Warn)
                PrimaryButton("فعّل الصلاحية", onClick = onGrantAccess)
            }
            return@Page
        }
        if (days.isEmpty()) { Muted("بنحسب الأرقام…"); return@Page }

        Segmented(listOf("النهارده", "امبارح", "آخر 7 أيام"), sel) { sel = it }

        val week = sel == 2
        val shown: DayUi = if (week) mergeWeek(days) else days.getOrElse(sel) { days[0] }
        val activeDays = if (week) days.count { it.totalSeconds > 0 }.coerceAtLeast(1) else 1
        val avg = days.drop(1).filter { it.totalSeconds > 0 }.map { it.totalSeconds }.let {
            if (it.isEmpty()) 0L else it.sum() / it.size
        }

        // Hero number
        AppCard(padding = 18.dp) {
            Muted(if (week) "متوسط وقت الشاشة في اليوم" else "وقت الشاشة", size = 13)
            Text(fmtDur(shown.totalSeconds / activeDays), fontSize = 34.sp, fontWeight = FontWeight.Bold)
            if (week) Muted("الإجمالي ${fmtDur(shown.totalSeconds)} في $activeDays يوم", size = 13)
            else if (avg > 0) {
                val d = ((shown.totalSeconds - avg) * 100 / avg).toInt()
                Text(
                    if (d <= 0) "▼ ${-d}% أقل من متوسطك" else "▲ $d% أكتر من متوسطك",
                    color = if (d <= 0) LocalStatus.current.ok else LocalStatus.current.warn,
                    fontSize = 14.sp, fontWeight = FontWeight.SemiBold
                )
            }
            val distracting = shown.apps.filter { it.distracting }.sumOf { it.seconds }
            if (shown.totalSeconds > 0) {
                val pct = (distracting * 100 / shown.totalSeconds).toInt()
                Spacer(Modifier.height(4.dp))
                Row { Muted("وقت المشتتات", size = 13, modifier = Modifier.weight(1f)); Muted("$pct%", size = 13) }
                Bar(pct / 100f, color = if (pct > 50) LocalStatus.current.warn else MaterialTheme.colorScheme.primary)
            }
        }

        // Week chart (always 7 days, the selected one highlighted)
        AppCard {
            Text("آخر 7 أيام", style = MaterialTheme.typography.titleMedium)
            val ordered = days.take(7).reversed()
            BarChart(
                values = ordered.map { it.totalSeconds },
                labels = ordered.map { it.short },
                highlight = if (week) -1 else ordered.size - 1 - sel,
                valueLabel = { v -> if (v >= 3600) "${v / 3600}س" else "${v / 60}د" }
            )
        }

        // Numbers
        TileRow {
            StatTile("فتح القفل", "${shown.unlocks / activeDays}", if (week) "في اليوم" else "مرة", Modifier.weight(1f))
            StatTile("مرات فتح التطبيقات", "${shown.apps.sumOf { it.opens } / activeDays}",
                if (week) "في اليوم" else "مرة", Modifier.weight(1f))
        }
        TileRow {
            StatTile("أول استخدام", shown.firstUse ?: "—", null, Modifier.weight(1f))
            StatTile("آخر استخدام", shown.lastUse ?: "—", null, Modifier.weight(1f))
        }
        val pickupsEvery = if (shown.unlocks > 0 && shown.totalSeconds > 0)
            (shown.totalSeconds / 60 / shown.unlocks).coerceAtLeast(1) else null
        TileRow {
            StatTile("متوسط القعدة", pickupsEvery?.let { "$it د" } ?: "—", "كل ما تفتح الموبايل", Modifier.weight(1f))
            StatTile("تشتيت اتمنع", "${shown.blocked}", "محاولة", Modifier.weight(1f),
                tone = if (shown.blocked > 0) Tone.Warn else null)
        }

        // Insights
        val insights = insightsFor(shown, week, avg, activeDays)
        if (insights.isNotEmpty()) {
            AppCard {
                Text("ملاحظات سريعة", style = MaterialTheme.typography.titleMedium)
                insights.forEach { line ->
                    Row(verticalAlignment = Alignment.Top) {
                        Text("•", color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.Bold)
                        Spacer(Modifier.width(8.dp))
                        Text(line, fontSize = 14.sp, lineHeight = 21.sp)
                    }
                }
            }
        }

        // Hourly
        AppCard {
            Text(if (week) "متوسط الاستخدام على مدار اليوم" else "على مدار اليوم", style = MaterialTheme.typography.titleMedium)
            BarChart(
                values = shown.hourly.map { (it / activeDays).toLong() },
                labels = List(24) { "" },
                height = 90.dp
            )
            Row(Modifier.fillMaxWidth()) {
                Muted("12 ص", size = 11, modifier = Modifier.weight(1f)); Muted("6 ص", size = 11, modifier = Modifier.weight(1f))
                Muted("12 ظ", size = 11, modifier = Modifier.weight(1f)); Muted("6 م", size = 11, modifier = Modifier.weight(1f))
            }
        }

        // Categories
        val cats = shown.apps.groupBy { it.category }.mapValues { e -> e.value.sumOf { it.seconds } }
            .entries.sortedByDescending { it.value }
        if (cats.isNotEmpty()) {
            AppCard {
                Text("الوقت راح فين", style = MaterialTheme.typography.titleMedium)
                val top = cats.first().value.coerceAtLeast(1L)
                cats.forEach { (cat, sec) ->
                    Row { Text(cat, fontSize = 14.sp, modifier = Modifier.weight(1f)); Muted(fmtDur(sec / activeDays), size = 13) }
                    Bar(sec.toFloat() / top, height = 6.dp)
                }
            }
        }

        // Apps
        AppCard(padding = 14.dp) {
            Text("التطبيقات", style = MaterialTheme.typography.titleMedium)
            if (shown.apps.isEmpty()) Muted("مفيش استخدام متسجل.")
            val top = shown.apps.firstOrNull()?.seconds?.coerceAtLeast(1L) ?: 1L
            shown.apps.take(12).forEach { a ->
                Column(Modifier.padding(vertical = 4.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(a.label, fontWeight = FontWeight.SemiBold, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Muted(a.category + if (a.opens > 0) " · اتفتح ${a.opens / activeDays} مرة" else "", size = 12)
                        }
                        Text(fmtDur(a.seconds / activeDays), fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                    }
                    if (a.limitMinutes != null && !week) {
                        val lim = a.limitMinutes * 60L
                        val left = (lim - a.seconds).coerceAtLeast(0L)
                        Bar(a.seconds.toFloat() / lim, color = if (left == 0L) LocalStatus.current.bad else LocalStatus.current.warn)
                        Muted(if (left == 0L) "خلص الحد اليومي (${a.limitMinutes} د)" else "الحد ${a.limitMinutes} د — فاضل ${fmtDur(left)}", size = 12)
                    } else {
                        Bar(a.seconds.toFloat() / top, height = 6.dp)
                    }
                }
            }
        }

        AppCard {
            Text("إيه اللي بيتجمع؟", style = MaterialTheme.typography.titleMedium)
            Muted("أرقام بس: دقايق كل تطبيق، وكام مرة اتفتح، والساعات، وعدد مرات فتح الشاشة والقفل، وأول وآخر استخدام، ومحاولات فتح تطبيق مقفول. مفيش رسايل ولا صور ولا ملفات.", size = 13)
            Muted(uploadedAt?.let { "آخر مرة اتبعتت للمتحكم: $it" } ?: "لسه ما اتبعتتش للمتحكم.", size = 12)
        }
    }
}

@Composable
fun Segmented(options: List<String>, selected: Int, onSelect: (Int) -> Unit) {
    Row(
        Modifier.fillMaxWidth().clip(CircleShape).background(MaterialTheme.colorScheme.surfaceVariant).padding(4.dp),
        horizontalArrangement = Arrangement.spacedBy(4.dp)
    ) {
        options.forEachIndexed { i, o ->
            val on = i == selected
            Box(
                Modifier.weight(1f).clip(CircleShape)
                    .background(if (on) MaterialTheme.colorScheme.surface else MaterialTheme.colorScheme.surfaceVariant)
                    .clickable { onSelect(i) }.padding(vertical = 9.dp),
                contentAlignment = Alignment.Center
            ) {
                Text(o, fontSize = 14.sp, fontWeight = if (on) FontWeight.Bold else FontWeight.Normal,
                    color = if (on) MaterialTheme.colorScheme.primary else LocalStatus.current.muted)
            }
        }
    }
}

/** Sum of up to 7 days (apps merged by package, hourly summed). */
fun mergeWeek(days: List<DayUi>): DayUi {
    val d = days.take(7)
    val apps = d.flatMap { it.apps }.groupBy { it.pkg }.map { (_, list) ->
        list.first().copy(seconds = list.sumOf { it.seconds }, opens = list.sumOf { it.opens }, limitMinutes = null)
    }.sortedByDescending { it.seconds }
    return DayUi(
        label = "آخر 7 أيام", short = "",
        totalSeconds = d.sumOf { it.totalSeconds },
        unlocks = d.sumOf { it.unlocks },
        screenOns = d.sumOf { it.screenOns },
        firstUse = null, lastUse = null,
        hourly = (0 until 24).map { h -> d.sumOf { it.hourly.getOrElse(h) { 0 } } },
        apps = apps,
        blocked = d.sumOf { it.blocked }
    )
}

/** A few honest sentences computed from the numbers (no guessing). */
fun insightsFor(day: DayUi, week: Boolean, avg: Long, activeDays: Int): List<String> {
    val out = mutableListOf<String>()
    if (day.totalSeconds <= 0) return out
    val peak = day.hourly.indices.maxByOrNull { day.hourly[it] } ?: 0
    if (day.hourly.getOrElse(peak) { 0 } > 0) out += "أكتر وقت استخدام حوالين الساعة ${hourName(peak)}."
    val night = (listOf(23) + (0..5)).sumOf { day.hourly.getOrElse(it) { 0 }.toLong() }
    if (night >= 15 * 60L * activeDays) out += "فيه ${fmtDur(night / activeDays)} استخدام متأخر بالليل (بعد 11). النوم بدري بيفرق في التركيز."
    day.apps.firstOrNull()?.let { a ->
        val pct = (a.seconds * 100 / day.totalSeconds).toInt()
        if (pct >= 25) out += "«${a.label}» واخد $pct% من وقتك${if (week) " الأسبوع ده" else ""}."
    }
    val distracting = day.apps.filter { it.distracting }.sumOf { it.seconds }
    val pct = (distracting * 100 / day.totalSeconds).toInt()
    if (pct >= 50) out += "أكتر من نص الوقت ($pct%) على تطبيقات مشتتة."
    else if (pct in 1..25) out += "وقت المشتتات قليل ($pct%) — برافو."
    if (!week && avg > 0 && day.totalSeconds < avg * 8 / 10) out += "النهارده أقل من متوسطك بفرق واضح 👏"
    if (day.blocked >= 5) out += "حاولت تفتح تطبيقات مقفولة ${day.blocked} مرة."
    return out.take(4)
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

@Composable
fun SettingsScreen(
    ui: SettingsUi,
    showLog: Boolean,
    currentTheme: AppThemeId = AppThemeId.System,
    onTheme: (AppThemeId) -> Unit = {},
    onConsent: (Boolean) -> Unit,
    onRemoteInput: (Boolean) -> Unit = {},
    onStopSharing: () -> Unit,
    onAccessOff: () -> Unit,
    onAccessOn: () -> Unit,
    onToggleLog: () -> Unit,
    onShowApps: () -> Unit,
    onUnlink: () -> Unit,
    onOpenAccount: () -> Unit = {},
    accountSignedIn: Boolean = false,
    accountEmail: String? = null,
    appsSlot: @Composable () -> Unit
) {
    Page {
        Text("الإعدادات", style = MaterialTheme.typography.headlineSmall)

        AppCard(onClick = onOpenAccount) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("حسابي (اختياري)", style = MaterialTheme.typography.titleMedium)
                    Muted(
                        if (accountSignedIn) "مسجّلة الدخول${accountEmail?.let { " — $it" } ?: ""} · منفصل عن ربط الجهاز"
                        else "سجّلي دخول حسابك عشان تشوفي مهامك — منفصل تمامًا عن ربط الجهاز.",
                        size = 13
                    )
                }
                if (accountSignedIn) Pill("داخلة", Tone.Ok) else Text("›", fontSize = 22.sp, color = LocalStatus.current.muted)
            }
        }

        AppCard {
            Text("المظهر والألوان", style = MaterialTheme.typography.titleMedium)
            Muted("اختاري شكل التطبيق.", size = 13)
            val opts = listOf(
                AppThemeId.Light to "فاتح", AppThemeId.Dark to "غامق",
                AppThemeId.RedLight to "أحمر فاتح", AppThemeId.RedDark to "أحمر غامق"
            )
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf(opts.subList(0, 2), opts.subList(2, 4)).forEach { pair ->
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        pair.forEach { (id, label) ->
                            FilterChip(
                                selected = currentTheme == id,
                                onClick = { onTheme(id) },
                                label = { Text(label) },
                                modifier = Modifier.weight(1f)
                            )
                        }
                    }
                }
            }
        }

        AppCard {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("مشاركة الشاشة", style = MaterialTheme.typography.titleMedium)
                    Muted(
                        when {
                            !ui.screenSupported -> "مش مدعومة على إصدار الأندرويد ده."
                            ui.consent -> "مسموحة — المتحكم يقدر يطلب يشوف الشاشة (لمدة 10 دقايق في المرة)."
                            else -> "مقفولة — الشاشة مش بتتشارك أبدًا."
                        }, size = 13
                    )
                }
                Switch(checked = ui.consent, onCheckedChange = onConsent, enabled = ui.screenSupported)
            }
            if (ui.consent && !ui.accessibilityOn) Notice("محتاجة «إمكانية الوصول» مفعّلة عشان تشتغل.", Tone.Warn)
            if (ui.consent) Muted(if (ui.consentSynced) "الموافقة وصلت للخادم ✓" else "بنبعت الموافقة للخادم…", size = 12)
            if (ui.consent) {
                HorizontalDivider(Modifier.padding(vertical = 10.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("السماح بالتحكم عن بُعد", style = MaterialTheme.typography.titleSmall)
                        Muted(
                            if (ui.remoteInput) "مسموح — المتحكم يقدر يضغط ويكتب على الشاشة. اقفليه في أي وقت."
                            else "مقفول — المتحكم يقدر يشوف بس، من غير ضغط أو كتابة.", size = 13
                        )
                    }
                    Switch(checked = ui.remoteInput, onCheckedChange = onRemoteInput, enabled = ui.accessibilityOn)
                }
                if (ui.remoteInput && !ui.accessibilityOn)
                    Notice("التحكم محتاج «إمكانية الوصول» مفعّلة.", Tone.Warn)
            }
            if (ui.sharingNow) {
                Notice("الشاشة بتتشارك دلوقتي.", Tone.Bad)
                SecondaryButton("إيقاف المشاركة فورًا", color = LocalStatus.current.bad, onClick = onStopSharing)
            }
            ui.lastFrame?.let { Muted("آخر صورة اتبعتت: $it", size = 12) }
            ui.screenError?.let { Muted("آخر مشكلة في التصوير: $it", size = 12) }
        }

        AppCard {
            Text("طريقة قفل التطبيقات", style = MaterialTheme.typography.titleMedium)
            Muted(
                when {
                    ui.accessibilityOn -> "سريعة — عن طريق «إمكانية الوصول»."
                    ui.overlayOn -> "عادية — عن طريق «الظهور فوق التطبيقات». شغالة مع كل التطبيقات، وبتاخد حوالي ثانية."
                    else -> "مش شغالة — فعّل «الظهور فوق التطبيقات» من تاب الصلاحيات."
                }, size = 13
            )
            if (ui.accessibilityOn) {
                Muted("إنستاباي أو تطبيق بنك مش راضي يفتح؟ اقفل «إمكانية الوصول» — القفل هيكمل بالطريقة العادية." +
                    if (!ui.overlayOn) " (فعّل «الظهور فوق التطبيقات» الأول.)" else "", size = 12)
                SecondaryButton("اقفل إمكانية الوصول", onClick = onAccessOff)
            } else {
                Muted("لو مش بتستخدم إنستاباي أو تطبيقات بنوك، ممكن تفعّل «إمكانية الوصول» عشان القفل يبقى أسرع ومشاركة الشاشة تشتغل.", size = 12)
                SecondaryButton("فعّل إمكانية الوصول", onClick = onAccessOn)
            }
        }

        AppCard {
            Text("الجهاز", style = MaterialTheme.typography.titleMedium)
            InfoRow("مربوط بـ", ui.controller ?: "لوحة التحكم")
            InfoRow("إصدار التطبيق", ui.version)
        }

        AppCard {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("سجل الأوامر", style = MaterialTheme.typography.titleMedium)
                    Muted("كل اللي اتطلب من الجهاز ده بيتسجل هنا.", size = 13)
                }
                TextButton(onClick = onToggleLog) { Text(if (showLog) "إخفاء" else "عرض") }
            }
            if (showLog) {
                if (ui.log.isEmpty()) Muted("السجل فاضي.")
                ui.log.forEach { LogRow(it) }
            }
        }

        AppCard {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("التطبيقات وحالتها", style = MaterialTheme.typography.titleMedium)
                    Muted("مين مقفول ومين مفتوح على الجهاز.", size = 13)
                }
                TextButton(onClick = onShowApps) { Text("عرض") }
            }
            appsSlot()
        }

        SecondaryButton("فصل الجهاز عن اللوحة", color = LocalStatus.current.bad, onClick = onUnlink)
        Muted("$APP_NAME — بيشتغل بموافقتك، وكل حاجة بيعملها بتظهر هنا.", size = 12, align = TextAlign.Center,
            modifier = Modifier.fillMaxWidth())
    }
}

@Composable
private fun InfoRow(k: String, v: String) {
    Row { Muted(k, modifier = Modifier.weight(1f)); Text(v, fontSize = 14.sp, fontWeight = FontWeight.SemiBold) }
}

// ---------------------------------------------------------------------------
// Account (OPTIONAL owner login — separate from the device agent)
// ---------------------------------------------------------------------------

data class AccountTaskUi(val title: String, val done: Boolean)
data class AccountUi(
    val signedIn: Boolean,
    val email: String? = null,
    val tasks: List<AccountTaskUi> = emptyList(),
    val loading: Boolean = false,
    val error: String? = null,
    val tasksFailed: Boolean = false
)

/**
 * The optional account screen. Signing in here lets the phone's user see
 * their own Mahameho tasks; it is independent of device pairing. The copy
 * says so, and logout only ends the account session.
 */
@Composable
fun AccountScreen(
    ui: AccountUi,
    onSignIn: (String, String) -> Unit,
    onSignOut: () -> Unit,
    onRefresh: () -> Unit,
    onBack: () -> Unit
) {
    Page {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("حسابي", style = MaterialTheme.typography.headlineSmall, modifier = Modifier.weight(1f))
            TextButton(onClick = onBack) { Text("رجوع") }
        }

        if (!ui.signedIn) {
            var email by remember { mutableStateOf("") }
            var password by remember { mutableStateOf("") }
            AppCard {
                Text("تسجيل الدخول (اختياري)", style = MaterialTheme.typography.titleMedium)
                Muted("ده منفصل تمامًا عن ربط الجهاز. الدخول هنا بيوريكي مهامك بس، ومبيديش أي تحكّم في الجهاز. وتسجيل الخروج مبيفكّش ربط الجهاز.", size = 13)
                Spacer(Modifier.height(4.dp))
                OutlinedTextField(
                    value = email, onValueChange = { email = it }, singleLine = true,
                    label = { Text("الإيميل") }, modifier = Modifier.fillMaxWidth(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email)
                )
                OutlinedTextField(
                    value = password, onValueChange = { password = it }, singleLine = true,
                    label = { Text("الباسورد") }, modifier = Modifier.fillMaxWidth(),
                    visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password)
                )
                if (ui.error != null) Notice(ui.error, Tone.Bad)
                PrimaryButton(
                    text = if (ui.loading) "لحظة…" else "تسجيل الدخول",
                    enabled = !ui.loading && email.isNotBlank() && password.isNotBlank()
                ) { onSignIn(email, password) }
            }
        } else {
            AppCard {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(ui.email ?: "مسجّلة الدخول", style = MaterialTheme.typography.titleMedium)
                        Muted("مسجّلة الدخول — ده حسابك، منفصل عن ربط الجهاز.", size = 13)
                    }
                    IconBadge(Icons.Filled.CheckCircle, Tone.Ok, size = 40.dp)
                }
            }
            AppCard {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("مهامي", style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
                    TextButton(onClick = onRefresh, enabled = !ui.loading) { Text(if (ui.loading) "…" else "تحديث") }
                }
                when {
                    ui.tasksFailed -> Notice("تعذّر تحميل المهام دلوقتي.", Tone.Warn)
                    ui.tasks.isEmpty() && !ui.loading -> Muted("مفيش مهام. ضيفيها من لوحة التحكم.", size = 13)
                    else -> Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        ui.tasks.forEach { t ->
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Icon(
                                    if (t.done) Icons.Filled.CheckCircle else Icons.Filled.Lock,
                                    contentDescription = null,
                                    tint = if (t.done) LocalStatus.current.ok else LocalStatus.current.muted,
                                    modifier = Modifier.size(18.dp)
                                )
                                Spacer(Modifier.width(8.dp))
                                Text(
                                    t.title, modifier = Modifier.weight(1f),
                                    textDecoration = if (t.done) androidx.compose.ui.text.style.TextDecoration.LineThrough else null,
                                    color = if (t.done) LocalStatus.current.muted else MaterialTheme.colorScheme.onSurface
                                )
                            }
                        }
                    }
                }
            }
            SecondaryButton("تسجيل الخروج", color = LocalStatus.current.bad, onClick = onSignOut)
        }
    }
}
