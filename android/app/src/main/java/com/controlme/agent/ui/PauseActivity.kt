package com.controlme.agent.ui

import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.addCallback
import com.controlme.agent.service.Pauses

/** Ten seconds and one question before an app the owner chose. */
class PauseActivity : ComponentActivity() {
    companion object { private const val SECONDS = 10; val WHY = listOf("حد باعتلي", "شغل", "زهقان", "من غير سبب") }
    private val main = Handler(Looper.getMainLooper())
    private var pkg = ""
    private var why = ""
    private var done = false

    override fun onCreate(savedInstanceState: Bundle?) { super.onCreate(savedInstanceState); onBackPressedDispatcher.addCallback(this) { answer(false) }; draw() }
    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); setIntent(intent); draw() }
    override fun onDestroy() { main.removeCallbacksAndMessages(null); super.onDestroy() }
    // Left through the home button or another app: not opened. No answer to log twice.
    override fun onStop() {
        super.onStop(); if (isFinishing || isChangingConfigurations) return
        if (!done) { done = true; Pauses.answered(this, pkg, false, why) }; finish()
    }

    private fun answer(open: Boolean) {
        if (done) return; done = true
        Pauses.answered(this, pkg, open, why)
        if (!open) startActivity(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        finish()
    }

    private fun draw() {
        main.removeCallbacksAndMessages(null); done = false; why = ""
        pkg = intent.getStringExtra("package").orEmpty()
        val label = runCatching { packageManager.getApplicationLabel(packageManager.getApplicationInfo(pkg, 0)).toString() }.getOrDefault(pkg)
        val d = resources.displayMetrics.density; fun px(v: Int) = (v * d).toInt()
        val dark = Look.dark(this); fun tone(a: String, b: String) = Color.parseColor(if (dark) a else b)
        val font = runCatching { Typeface.createFromAsset(assets, "native/alexandria.ttf") }.getOrDefault(Typeface.DEFAULT)
        fun text(t: String, size: Float, color: Int, bold: Boolean) = TextView(this).apply { text = t; textDirection = View.TEXT_DIRECTION_RTL; textSize = size; setTextColor(color); gravity = Gravity.CENTER; setTypeface(font, if (bold) Typeface.BOLD else Typeface.NORMAL) }
        fun shape(c: Int) = GradientDrawable().apply { setColor(c); cornerRadius = 18 * d }
        val card = tone("#2E2B66", "#E9EBF8"); val teal = tone("#22E0C6", "#4C5BDC"); val on = tone("#09102E", "#FFFFFF"); val ink = tone("#F3F2FC", "#2A2E43")
        val box = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; gravity = Gravity.CENTER; layoutDirection = View.LAYOUT_DIRECTION_RTL; setBackgroundColor(Look.background(this@PauseActivity)); setPadding(px(28), px(28), px(28), px(28)) }
        val count = text("$SECONDS", 56f, ink, true)
        box.addView(View(this), LinearLayout.LayoutParams(1, 0, 1f)); box.addView(count)
        box.addView(text("عاوز تفتح «$label» ليه؟", 24f, ink, true).apply { setPadding(0, px(16), 0, px(20)) })
        val chips = ArrayList<TextView>()
        WHY.chunked(2).forEach { two ->
            val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
            two.forEach { w -> val b = text(w, 16f, ink, false).apply { background = shape(card); isClickable = true; isFocusable = true
                setOnClickListener { why = w; chips.forEach { it.background = shape(if (it === this) teal else card); it.setTextColor(if (it === this) on else ink) } } }
                chips += b; row.addView(b, LinearLayout.LayoutParams(0, px(54), 1f).apply { setMargins(px(5), px(5), px(5), px(5)) }) }
            box.addView(row, LinearLayout.LayoutParams(-1, -2))
        }
        box.addView(View(this), LinearLayout.LayoutParams(1, 0, 1f))
        box.addView(text("مش دلوقتي", 17f, on, true).apply { background = shape(teal); isClickable = true; isFocusable = true; setOnClickListener { answer(false) } }, LinearLayout.LayoutParams(-1, px(56)))
        val open = text("استنى شوية", 16f, ink, false).apply { background = shape(card); alpha = .5f }
        box.addView(open, LinearLayout.LayoutParams(-1, px(54)).apply { topMargin = px(12) })
        setContentView(box); Look.bars(this, Look.background(this))
        for (i in 1..SECONDS) main.postDelayed({
            count.text = "${SECONDS - i}"
            if (i == SECONDS) { count.visibility = View.INVISIBLE; open.text = "افتحه"; open.alpha = 1f; open.isClickable = true; open.isFocusable = true; open.setOnClickListener { answer(true) } }
        }, i * 1000L)
    }
}
