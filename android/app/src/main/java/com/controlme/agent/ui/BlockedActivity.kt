package com.controlme.agent.ui

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * Overlay shown when a blocked app comes to the foreground (best-effort mode).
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
            MaterialTheme {
                CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Rtl) {
                    Column(
                        modifier = Modifier.fillMaxSize().padding(28.dp),
                        verticalArrangement = Arrangement.Center,
                        horizontalAlignment = Alignment.CenterHorizontally
                    ) {
                        Text(if (limit) "⏳" else "🔒", fontSize = 56.sp)
                        Text(
                            if (limit) "خلّص وقتك النهارده" else "التطبيق ده مقفول دلوقتي",
                            fontSize = 24.sp, fontWeight = FontWeight.Bold,
                            modifier = Modifier.padding(top = 12.dp)
                        )
                        Text(
                            if (limit) "«$label» وصل للحد اليومي اللي المتحكم حدّده. هيفتح تاني بكرة."
                            else "«$label» مقفول بقاعدة من المتحكم في حسابك عن طريق ControlMe.",
                            modifier = Modifier.padding(top = 12.dp)
                        )
                        Button(
                            onClick = {
                                startActivity(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
                                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                                finish()
                            },
                            modifier = Modifier.fillMaxWidth().padding(top = 28.dp)
                        ) { Text("رجوع للشاشة الرئيسية") }
                    }
                }
            }
        }
    }
}
