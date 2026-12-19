package com.controlme.agent.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Shapes
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * Design system for the managed device's app: one indigo brand colour,
 * status colours that mean the same thing everywhere (green = working,
 * amber = needs a tap, red = stopped), roomy cards, and large clear
 * buttons. The whole UI is Arabic, so it is always laid out RTL.
 */

/** Status colours that read well on both light and dark backgrounds. */
data class StatusColors(
    val ok: Color, val okBg: Color,
    val warn: Color, val warnBg: Color,
    val bad: Color, val badBg: Color,
    val muted: Color, val line: Color, val track: Color
)

private val LightStatus = StatusColors(
    ok = Color(0xFF15803D), okBg = Color(0xFFDCFCE7),
    warn = Color(0xFFB45309), warnBg = Color(0xFFFEF3C7),
    bad = Color(0xFFB91C1C), badBg = Color(0xFFFEE2E2),
    muted = Color(0xFF64748B), line = Color(0xFFE2E8F0), track = Color(0xFFEEF2FF)
)
private val DarkStatus = StatusColors(
    ok = Color(0xFF4ADE80), okBg = Color(0xFF14532D),
    warn = Color(0xFFFBBF24), warnBg = Color(0xFF451A03),
    bad = Color(0xFFF87171), badBg = Color(0xFF450A0A),
    muted = Color(0xFF94A3B8), line = Color(0xFF262B40), track = Color(0xFF1E2238)
)
private val RedLightStatus = LightStatus.copy(
    muted = Color(0xFF876A6E), line = Color(0xFFF0DDDD), track = Color(0xFFFCE7E7)
)
private val RedDarkStatus = DarkStatus.copy(
    muted = Color(0xFFA3848A), line = Color(0xFF3A2025), track = Color(0xFF331C20)
)

/** The four colour themes the user can pick (System follows the phone). */
enum class AppThemeId { System, Light, Dark, RedLight, RedDark;
    companion object {
        fun from(s: String?) = entries.firstOrNull { it.name == s } ?: System
    }
}

val LocalStatus = staticCompositionLocalOf { LightStatus }

/** Where long pages start scrolled (0 in the app; used by screenshot tests). */
val LocalInitialScroll = staticCompositionLocalOf { 0 }

object Brand {
    val Indigo = Color(0xFF4F46E5)
    val IndigoDeep = Color(0xFF312E81)
    val IndigoLight = Color(0xFFA5B4FC)
}

@Composable
fun AppTheme(
    themeId: AppThemeId = AppThemeId.System,
    dark: Boolean = isSystemInDarkTheme(),
    content: @Composable () -> Unit
) {
    val isDark = when (themeId) {
        AppThemeId.System -> dark
        AppThemeId.Dark, AppThemeId.RedDark -> true
        else -> false
    }
    val red = themeId == AppThemeId.RedLight || themeId == AppThemeId.RedDark
    val scheme = when {
        red && isDark -> darkColorScheme(
            primary = Color(0xFFF87171), onPrimary = Color(0xFF120A0B),
            primaryContainer = Color(0xFF7F1D1D), onPrimaryContainer = Color(0xFFFECACA),
            secondaryContainer = Color(0xFF331C20), onSecondaryContainer = Color(0xFFFECACA),
            background = Color(0xFF120A0B), onBackground = Color(0xFFF7EEF0),
            surface = Color(0xFF1D1113), onSurface = Color(0xFFF7EEF0),
            surfaceVariant = Color(0xFF331C20), onSurfaceVariant = Color(0xFFA3848A),
            outline = Color(0xFF3A2025)
        )
        red -> lightColorScheme(
            primary = Color(0xFFDC2626), onPrimary = Color.White,
            primaryContainer = Color(0xFFFCE7E7), onPrimaryContainer = Color(0xFF7F1D1D),
            secondaryContainer = Color(0xFFFCE7E7), onSecondaryContainer = Color(0xFF7F1D1D),
            background = Color(0xFFFBF6F6), onBackground = Color(0xFF1D1416),
            surface = Color.White, onSurface = Color(0xFF1D1416),
            surfaceVariant = Color(0xFFF6E7E7), onSurfaceVariant = Color(0xFF876A6E),
            outline = Color(0xFFF0DDDD)
        )
        isDark -> darkColorScheme(
            primary = Brand.IndigoLight, onPrimary = Color(0xFF1E1B4B),
            primaryContainer = Color(0xFF312E81), onPrimaryContainer = Color(0xFFE0E7FF),
            secondaryContainer = Color(0xFF262B4A), onSecondaryContainer = Color(0xFFE0E7FF),
            background = Color(0xFF0B0D17), onBackground = Color(0xFFE2E8F0),
            surface = Color(0xFF151827), onSurface = Color(0xFFE2E8F0),
            surfaceVariant = Color(0xFF1E2238), onSurfaceVariant = Color(0xFF94A3B8),
            outline = Color(0xFF262B40)
        )
        else -> lightColorScheme(
            primary = Brand.Indigo, onPrimary = Color.White,
            primaryContainer = Color(0xFFE0E7FF), onPrimaryContainer = Color(0xFF312E81),
            secondaryContainer = Color(0xFFEEF2FF), onSecondaryContainer = Color(0xFF312E81),
            background = Color(0xFFF6F7FB), onBackground = Color(0xFF0F172A),
            surface = Color.White, onSurface = Color(0xFF0F172A),
            surfaceVariant = Color(0xFFF1F5F9), onSurfaceVariant = Color(0xFF64748B),
            outline = Color(0xFFE2E8F0)
        )
    }
    val base = Typography()
    val type = base.copy(
        headlineSmall = base.headlineSmall.copy(fontWeight = FontWeight.Bold, fontSize = 24.sp),
        titleLarge = base.titleLarge.copy(fontWeight = FontWeight.Bold, fontSize = 20.sp),
        titleMedium = base.titleMedium.copy(fontWeight = FontWeight.SemiBold, fontSize = 16.sp),
        bodyLarge = base.bodyLarge.copy(fontSize = 16.sp, lineHeight = 24.sp),
        bodyMedium = base.bodyMedium.copy(fontSize = 14.sp, lineHeight = 21.sp),
        labelLarge = base.labelLarge.copy(fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
    )
    MaterialTheme(
        colorScheme = scheme,
        typography = type,
        shapes = Shapes(
            small = RoundedCornerShape(12.dp),
            medium = RoundedCornerShape(16.dp),
            large = RoundedCornerShape(22.dp)
        )
    ) {
        CompositionLocalProvider(
            LocalLayoutDirection provides LayoutDirection.Rtl,
            LocalStatus provides when {
                red && isDark -> RedDarkStatus
                red -> RedLightStatus
                isDark -> DarkStatus
                else -> LightStatus
            }
        ) {
            Surface(color = MaterialTheme.colorScheme.background, content = content)
        }
    }
}

// ---------------------------------------------------------------------------
// Building blocks
// ---------------------------------------------------------------------------

/** White rounded card with a hairline border (no heavy shadows). */
@Composable
fun AppCard(
    modifier: Modifier = Modifier,
    padding: Dp = 16.dp,
    onClick: (() -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit
) {
    val shape = MaterialTheme.shapes.medium
    Column(
        modifier
            .fillMaxWidth()
            .clip(shape)
            .background(MaterialTheme.colorScheme.surface)
            .border(1.dp, LocalStatus.current.line, shape)
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
            .padding(padding),
        verticalArrangement = Arrangement.spacedBy(8.dp),
        content = content
    )
}

@Composable
fun SectionTitle(text: String, modifier: Modifier = Modifier, action: (@Composable () -> Unit)? = null) {
    Row(modifier.fillMaxWidth().padding(top = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(text, style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
        action?.invoke()
    }
}

@Composable
fun Muted(text: String, modifier: Modifier = Modifier, size: Int = 14, align: TextAlign? = null) {
    Text(text, modifier = modifier, color = LocalStatus.current.muted, fontSize = size.sp,
        lineHeight = (size * 1.5).sp, textAlign = align)
}

enum class Tone { Ok, Warn, Bad, Brand, Neutral }

@Composable
fun toneColors(tone: Tone): Pair<Color, Color> {
    val s = LocalStatus.current
    return when (tone) {
        Tone.Ok -> s.ok to s.okBg
        Tone.Warn -> s.warn to s.warnBg
        Tone.Bad -> s.bad to s.badBg
        Tone.Brand -> MaterialTheme.colorScheme.primary to MaterialTheme.colorScheme.secondaryContainer
        Tone.Neutral -> s.muted to MaterialTheme.colorScheme.surfaceVariant
    }
}

/** Small rounded label: "متصل", "مفعّلة", "اختياري"… */
@Composable
fun Pill(text: String, tone: Tone, modifier: Modifier = Modifier) {
    val (fg, bg) = toneColors(tone)
    Text(
        text,
        modifier = modifier.clip(CircleShape).background(bg).padding(horizontal = 10.dp, vertical = 3.dp),
        color = fg, fontSize = 12.sp, fontWeight = FontWeight.SemiBold
    )
}

/** Round tinted icon (status / step marker). */
@Composable
fun IconBadge(icon: ImageVector, tone: Tone, size: Dp = 44.dp) {
    val (fg, bg) = toneColors(tone)
    Box(Modifier.size(size).clip(CircleShape).background(bg), contentAlignment = Alignment.Center) {
        Icon(icon, contentDescription = null, tint = fg, modifier = Modifier.size(size * 0.5f))
    }
}

/** Glyph badge for things core icons do not cover (e.g. "⏱"). */
@Composable
fun GlyphBadge(glyph: String, tone: Tone, size: Dp = 44.dp) {
    val (fg, bg) = toneColors(tone)
    Box(Modifier.size(size).clip(CircleShape).background(bg), contentAlignment = Alignment.Center) {
        Text(glyph, color = fg, fontSize = (size.value * 0.42f).sp, fontWeight = FontWeight.Bold)
    }
}

@Composable
fun PrimaryButton(text: String, modifier: Modifier = Modifier, enabled: Boolean = true, onClick: () -> Unit) {
    Button(
        onClick = onClick, enabled = enabled,
        modifier = modifier.fillMaxWidth().height(52.dp),
        shape = MaterialTheme.shapes.small,
        colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.primary)
    ) { Text(text, style = MaterialTheme.typography.labelLarge) }
}

@Composable
fun SecondaryButton(text: String, modifier: Modifier = Modifier, color: Color? = null, onClick: () -> Unit) {
    OutlinedButton(
        onClick = onClick,
        modifier = modifier.fillMaxWidth().height(48.dp),
        shape = MaterialTheme.shapes.small
    ) { Text(text, color = color ?: MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.labelLarge) }
}

/** Big number with a caption, for the stats grid. */
@Composable
fun StatTile(label: String, value: String, sub: String? = null, modifier: Modifier = Modifier, tone: Tone? = null) {
    val shape = MaterialTheme.shapes.medium
    Column(
        modifier
            .clip(shape)
            .background(MaterialTheme.colorScheme.surface)
            .border(1.dp, LocalStatus.current.line, shape)
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp)
    ) {
        Muted(label, size = 13)
        Text(value, fontSize = 22.sp, fontWeight = FontWeight.Bold,
            color = tone?.let { toneColors(it).first } ?: MaterialTheme.colorScheme.onSurface)
        if (sub != null) Muted(sub, size = 12)
    }
}

/** Two tiles side by side. */
@Composable
fun TileRow(content: @Composable RowScope.() -> Unit) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp), content = content)
}

/** Rounded progress bar (0..1). */
@Composable
fun Bar(fraction: Float, modifier: Modifier = Modifier, color: Color = MaterialTheme.colorScheme.primary, height: Dp = 8.dp) {
    Box(
        modifier.fillMaxWidth().height(height).clip(CircleShape).background(LocalStatus.current.track)
    ) {
        Box(Modifier.fillMaxWidth(fraction.coerceIn(0f, 1f)).fillMaxHeight().clip(CircleShape).background(color))
    }
}

/** Segmented step progress: one segment per step, done ones filled. */
@Composable
fun StepDots(total: Int, done: Int, current: Int) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        for (i in 0 until total) {
            val c = when {
                i < done || i < current -> MaterialTheme.colorScheme.primary
                i == current -> MaterialTheme.colorScheme.primary.copy(alpha = 0.45f)
                else -> LocalStatus.current.track
            }
            Box(Modifier.weight(1f).height(6.dp).clip(CircleShape).background(c))
        }
    }
}

/**
 * Simple vertical bar chart (no chart library): [values] in any unit,
 * [labels] under each bar, [highlight] index drawn in the brand colour.
 */
@Composable
fun BarChart(
    values: List<Long>,
    labels: List<String>,
    modifier: Modifier = Modifier,
    highlight: Int = -1,
    height: Dp = 120.dp,
    valueLabel: ((Long) -> String)? = null
) {
    val max = (values.maxOrNull() ?: 0L).coerceAtLeast(1L)
    val primary = MaterialTheme.colorScheme.primary
    val soft = primary.copy(alpha = 0.35f)
    Row(modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        values.forEachIndexed { i, v ->
            Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
                // value label, bar area and day label each get a fixed
                // height, so the tallest bar never pushes its label out.
                if (valueLabel != null) {
                    Box(Modifier.height(14.dp), contentAlignment = Alignment.BottomCenter) {
                        if (v > 0) Text(valueLabel(v), fontSize = 9.sp, color = LocalStatus.current.muted, maxLines = 1)
                    }
                }
                Box(Modifier.height(height).fillMaxWidth(), contentAlignment = Alignment.BottomCenter) {
                    val f = v.toFloat() / max
                    Box(
                        Modifier.width(18.dp)
                            .height((height.value * f).coerceAtLeast(if (v > 0) 3f else 2f).dp)
                            .clip(RoundedCornerShape(topStart = 6.dp, topEnd = 6.dp))
                            .background(if (i == highlight) primary else if (v > 0) soft else LocalStatus.current.track)
                    )
                }
                Spacer(Modifier.height(4.dp))
                Text(labels.getOrElse(i) { "" }, fontSize = 10.sp, color = LocalStatus.current.muted, maxLines = 1)
            }
        }
    }
}

/** A row in a checklist: tick or number, title and a short line. */
@Composable
fun CheckRow(index: Int, title: String, sub: String, done: Boolean, optional: Boolean, onClick: (() -> Unit)?) {
    val s = LocalStatus.current
    Row(
        Modifier.fillMaxWidth()
            .clip(MaterialTheme.shapes.small)
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
            .padding(vertical = 10.dp, horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Box(
            Modifier.size(30.dp).clip(CircleShape)
                .background(if (done) s.okBg else MaterialTheme.colorScheme.surfaceVariant),
            contentAlignment = Alignment.Center
        ) {
            if (done) Icon(Icons.Filled.Check, null, tint = s.ok, modifier = Modifier.size(18.dp))
            else Text("${index + 1}", fontSize = 13.sp, fontWeight = FontWeight.Bold, color = s.muted)
        }
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(title, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
            Muted(sub, size = 13)
        }
        if (done) Pill("مفعّلة", Tone.Ok)
        else if (optional) Pill("اختياري", Tone.Neutral)
        else Pill("مطلوبة", Tone.Warn)
    }
}

val Body = TextStyle(fontSize = 16.sp, lineHeight = 25.sp)
