package com.controlme.agent.ui

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

/**
 * Overlay shown when a blocked app comes to the foreground (best-effort mode).
 * It explains the block plainly; the user can go back to the home screen.
 * It never pretends the app was removed or hidden — without Device Owner it
 * was not.
 */
class BlockedActivity : ComponentActivity() {
    companion object { const val EXTRA_PACKAGE = "package" }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val pkg = intent.getStringExtra(EXTRA_PACKAGE).orEmpty()
        setContent {
            MaterialTheme {
                Column(
                    modifier = Modifier.fillMaxSize().padding(24.dp),
                    verticalArrangement = Arrangement.Center,
                    horizontalAlignment = Alignment.CenterHorizontally
                ) {
                    Text("This app is blocked", style = MaterialTheme.typography.headlineMedium)
                    Text(
                        "Package: $pkg\nBlocked by your administrator via ControlMe.",
                        modifier = Modifier.padding(top = 16.dp)
                    )
                    Button(
                        onClick = { finish() },
                        modifier = Modifier.padding(top = 24.dp)
                    ) { Text("Go back") }
                }
            }
        }
    }
}
