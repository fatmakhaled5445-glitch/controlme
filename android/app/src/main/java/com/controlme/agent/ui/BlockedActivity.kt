package com.controlme.agent.ui

import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.text.format.DateUtils
import android.view.Gravity
import android.view.View
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.addCallback
import com.controlme.agent.MainActivity
import com.controlme.agent.service.CommandExecutor
import java.util.Calendar

/** Shown over an app that is locked now: what is locked and when it opens. */
class BlockedActivity : ComponentActivity() {
    companion object {
        const val EXTRA_PACKAGE = "package"
        const val EXTRA_REASON = "reason" // "limit" | "rule"
    }

    override fun onCreate(savedInstanceState: Bundle?) { super.onCreate(savedInstanceState); draw(); onBackPressedDispatcher.addCallback(this) { home() } }
    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); setIntent(intent); draw() }

    private fun home() {
        startActivity(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); finish()
    }

    private fun draw() {
        val pkg = intent.getStringExtra(EXTRA_PACKAGE).orEmpty()
        val limit = intent.getStringExtra(EXTRA_REASON) == "limit"
        val label = runCatching { packageManager.getApplicationLabel(packageManager.getApplicationInfo(pkg, 0)).toString() }.getOrDefault(pkg)
        val at = if (limit) null else runCatching { CommandExecutor(this).opensAt(pkg) }.getOrNull()
        val d = resources.displayMetrics.density
        fun px(v: Int) = (v * d).toInt()
        val font = runCatching { Typeface.createFromAsset(assets, "native/alexandria.ttf") }.getOrDefault(Typeface.DEFAULT)
        fun text(t: String, size: Float, color: Int, bold: Boolean) = TextView(this).apply {
            text = t; textDirection = View.TEXT_DIRECTION_RTL; textSize = size; setTextColor(color); gravity = Gravity.CENTER; setTypeface(font, if (bold) Typeface.BOLD else Typeface.NORMAL)
        }
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL; gravity = Gravity.CENTER; layoutDirection = View.LAYOUT_DIRECTION_RTL
            setBackgroundColor(Color.parseColor("#141230")); setPadding(px(28), px(28), px(28), px(28))
        }
        box.addView(View(this), LinearLayout.LayoutParams(1, 0, 1f))
        box.addView(ImageView(this).apply {
            setImageResource(android.R.drawable.ic_lock_lock); setColorFilter(Color.WHITE); scaleType = ImageView.ScaleType.FIT_CENTER; setPadding(px(28), px(28), px(28), px(28))
            background = GradientDrawable(GradientDrawable.Orientation.TL_BR, intArrayOf(Color.parseColor("#5F4DF0"), Color.parseColor("#B238C6"))).apply { cornerRadius = 36 * d }
        }, LinearLayout.LayoutParams(px(112), px(112)))
        box.addView(text(if (limit) "وقت «$label» خلص" else "«$label» مقفول", 26f, Color.parseColor("#F3F2FC"), true).apply { setPadding(0, px(24), 0, px(10)) })
        box.addView(text(if (limit) "هيفتح تاني بكرة" else if (at != null) "هيفتح ${time(at)}" else "الفتح من عند الشخص اللي بيقفلك", 17f, Color.parseColor("#D9D7F2"), false))
        box.addView(View(this), LinearLayout.LayoutParams(1, 0, 1f))
        box.addView(text("شوف مهامك", 17f, Color.parseColor("#09102E"), true).apply {
            background = GradientDrawable().apply { setColor(Color.parseColor("#22E0C6")); cornerRadius = 18 * d }
            isClickable = true; isFocusable = true
            setOnClickListener { startActivity(Intent(this@BlockedActivity, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); finish() }
        }, LinearLayout.LayoutParams(-1, px(56)))
        setContentView(box)
        @Suppress("DEPRECATION") window.statusBarColor = Color.parseColor("#141230")
        @Suppress("DEPRECATION") window.navigationBarColor = Color.parseColor("#141230")
    }

    private fun time(ms: Long): String {
        val c = Calendar.getInstance().apply { timeInMillis = ms }; val h = c.get(Calendar.HOUR_OF_DAY)
        val clock = "الساعة %d:%02d %s".format(java.util.Locale.US, if (h % 12 == 0) 12 else h % 12, c.get(Calendar.MINUTE), if (h < 12) "ص" else "م")
        val tomorrow = DateUtils.isToday(ms - DateUtils.DAY_IN_MILLIS)
        return if (DateUtils.isToday(ms)) clock else if (tomorrow) "بكرة $clock" else "يوم ${c.get(Calendar.DAY_OF_MONTH)}/${c.get(Calendar.MONTH) + 1} $clock"
    }
}
