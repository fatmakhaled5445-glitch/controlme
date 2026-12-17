package com.controlme.agent.ui

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp

/**
 * Shown when a blocked app comes to the foreground (best-effort mode).
 * It says plainly why (a rule, or today's time limit) and lets the user go
 * home. It never pretends the app was removed or hidden.
 */
class BlockedActivity : ComponentActivity() {
    companion object {
        const val EXTRA_PACKAGE = "package"
        const val EXTRA_REASON = "reason" // "limit" | "rule"
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val pkg = intent.getStringExtra(EXTRA_PACKAGE).orEmpty()
        val limit = intent.getStringExtra(EXTRA_REASON) == "limit"
        val label = runCatching {
            packageManager.getApplicationLabel(packageManager.getApplicationInfo(pkg, 0)).toString()
        }.getOrDefault(pkg)
        setContent {
            AppTheme {
                BlockedScreen(label, limit) {
                    startActivity(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    finish()
                }
            }
        }
    }
}

@Composable
fun BlockedScreen(label: String, limit: Boolean, onHome: () -> Unit) {
    Column(
        Modifier.fillMaxSize().padding(28.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        if (limit) GlyphBadge("⏳", Tone.Warn, 96.dp) else IconBadge(Icons.Filled.Lock, Tone.Brand, 96.dp)
        Spacer(Modifier.height(20.dp))
        Text(
            if (limit) "خلص وقتك النهارده" else "«$label» مقفول دلوقتي",
            style = MaterialTheme.typography.headlineSmall, textAlign = TextAlign.Center
        )
        Spacer(Modifier.height(10.dp))
        Muted(
            if (limit) "«$label» وصل للحد اليومي. هيفتح تاني بكرة."
            else "ده وقت تركيز. التطبيق هيفتح لوحده لما القفل يخلص — تقدر تشوف إمتى من «$APP_NAME».",
            size = 16, align = TextAlign.Center
        )
        Spacer(Modifier.height(28.dp))
        Box(Modifier.fillMaxWidth()) { PrimaryButton("رجوع للشاشة الرئيسية", onClick = onHome) }
    }
}
