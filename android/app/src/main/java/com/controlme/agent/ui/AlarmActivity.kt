package com.controlme.agent.ui

import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.KeyEvent
import android.view.WindowManager
import android.widget.Button
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.addCallback
import android.content.Intent
import com.controlme.agent.MainActivity
import com.controlme.agent.service.AlarmService
import org.json.JSONObject

/** The ringing alarm, over the lock screen. */
class AlarmActivity : ComponentActivity() {
    companion object { @Volatile var visible = false; private set }

    private var host: WebHost? = null
    private var solved = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val alarm = AlarmService.current
        if (alarm == null) { finish(); return }
        if (Build.VERSION.SDK_INT >= 27) { setShowWhenLocked(true); setTurnScreenOn(true) }
        else @Suppress("DEPRECATION") window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        @Suppress("DEPRECATION") window.statusBarColor = android.graphics.Color.parseColor("#FF5C9C")
        @Suppress("DEPRECATION") window.navigationBarColor = android.graphics.Color.parseColor("#FFB169")
        onBackPressedDispatcher.addCallback(this) { } // not a way out
        val frame = FrameLayout(this)
        val h = WebHost(this) { name, _, reply ->
            when (name) {
                "info" -> reply(JSONObject().put("platform", "android").put("version", com.controlme.agent.BuildConfig.VERSION_NAME)
                    .put("url", com.controlme.agent.BuildConfig.SUPABASE_URL).put("anon", "")
                    .put("ring", JSONObject().put("alarm", alarm).put("snoozes", AlarmService.snoozes).put("test", AlarmService.test)))
                "ring.ready" -> { runOnUiThread { frame.findViewWithTag<Button>("fallback")?.let { frame.removeView(it) } }; ready = true; reply(null) }
                "alarm.stop" -> { val test = AlarmService.test; solved = true; AlarmService.stop(this); reply(null); if (test) runOnUiThread { leave() } }
                "alarm.snooze" -> { solved = true; AlarmService.snooze(this); reply(null); runOnUiThread { finish() } }
                "ring.closed" -> runOnUiThread { leave() }
                else -> reply(null)
            }
        }
        host = h
        frame.addView(h.web, FrameLayout.LayoutParams(-1, -1))
        setContentView(frame)
        h.start()
        // If the page cannot open at all, the alarm must still be stoppable.
        frame.postDelayed({
            if (!ready && !isFinishing) frame.addView(Button(this).apply {
                tag = "fallback"; text = "وقّف المنبّه"; textSize = 22f
                setOnClickListener { solved = true; AlarmService.stop(this@AlarmActivity); finish() }
            }, FrameLayout.LayoutParams(-2, -2, Gravity.CENTER))
        }, 12_000L)
    }

    @Volatile private var ready = false

    private fun leave() { startActivity(Intent(this, MainActivity::class.java)); finish() }

    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); if (AlarmService.current == null && !solved) finish() }
    override fun onResume() { super.onResume(); visible = true; if (AlarmService.current == null && !solved) finish() }
    override fun onPause() { visible = false; super.onPause() }
    override fun onDestroy() { host?.destroy(); host = null; super.onDestroy() }

    // Volume keys do nothing while it rings.
    override fun dispatchKeyEvent(e: KeyEvent): Boolean =
        if (!solved && (e.keyCode == KeyEvent.KEYCODE_VOLUME_DOWN || e.keyCode == KeyEvent.KEYCODE_VOLUME_UP || e.keyCode == KeyEvent.KEYCODE_VOLUME_MUTE)) true
        else super.dispatchKeyEvent(e)
}
