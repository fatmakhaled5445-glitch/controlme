package com.controlme.agent.ui

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.view.View
import android.widget.RemoteViews
import com.controlme.agent.MainActivity
import com.controlme.agent.R
import com.controlme.agent.service.Alarms
import com.controlme.agent.service.Daily
import java.util.Calendar

/** Home screen: what is left of the goal, the next task, the next alarm. */
class DayWidget : AppWidgetProvider() {
    override fun onUpdate(c: Context, m: AppWidgetManager, ids: IntArray) { shown = ""; Thread { runCatching { refresh(c) } }.start() }

    companion object {
        @Volatile private var shown = ""
        private fun mine(c: Context) = ComponentName(c, DayWidget::class.java)
        fun count(c: Context) = runCatching { AppWidgetManager.getInstance(c).getAppWidgetIds(mine(c)).size }.getOrDefault(0)
        fun canPin(c: Context) = runCatching { AppWidgetManager.getInstance(c).isRequestPinAppWidgetSupported }.getOrDefault(false)
        fun pin(c: Context) = runCatching { AppWidgetManager.getInstance(c).requestPinAppWidget(mine(c), null, null) }.getOrDefault(false)

        private fun alarmText(c: Context): String {
            val at = c.getSharedPreferences("alarms", Context.MODE_PRIVATE).getLong("next_at", 0L); if (at <= System.currentTimeMillis()) return "مفيش منبّه"
            val k = Calendar.getInstance().apply { timeInMillis = at }; val h = k.get(Calendar.HOUR_OF_DAY)
            val clock = "%d:%02d %s".format(java.util.Locale.US, if (h % 12 == 0) 12 else h % 12, k.get(Calendar.MINUTE), if (h < 12) "ص" else "م")
            val days = ((at - com.controlme.agent.service.UsageTracker.dayBounds(0).first) / 86_400_000L).toInt()
            val name = when (days) { 0 -> "النهارده"; 1 -> "بكرة"; else -> listOf("الأحد", "الاتنين", "التلات", "الأربع", "الخميس", "الجمعة", "السبت")[k.get(Calendar.DAY_OF_WEEK) - 1] }
            return "$name $clock"
        }

        fun refresh(c: Context) {
            if (count(c) == 0) { shown = ""; return }
            val d = Daily.data(c); val used = Daily.usedToday(c, d); val lim = d.optLong("goal") * 60; val dark = Look.dark(c)
            val big = if (lim <= 0) Daily.spoken(used) else if (used < lim) "فاضلك ${Daily.spoken(lim - used)}" else "عديت الهدف"
            val small = if (lim <= 0) "النهارده" else "من ${Daily.spoken(lim)}"
            val task = d.optString("next").ifBlank { if (d.optInt("done") > 0) "خلصت مهامك" else "مفيش مهام" }
            val alarm = alarmText(c); val pct = if (lim > 0) (used * 100 / lim).toInt().coerceIn(0, 100) else 0
            val now = listOf(big, small, task, alarm, pct, dark, count(c)).joinToString("|"); if (now == shown) return
            val v = RemoteViews(c.packageName, R.layout.widget_day)
            v.setInt(R.id.box, "setBackgroundResource", if (dark) R.drawable.widget_dark else R.drawable.widget_light)
            val ink = if (dark) 0xFFF3F2FC.toInt() else 0xFF2A2E43.toInt(); val sub = if (dark) 0xFFC0BDE8.toInt() else 0xFF5C627E.toInt()
            listOf(R.id.big, R.id.task, R.id.alarm).forEach { v.setTextColor(it, ink) }; listOf(R.id.small, R.id.task_l, R.id.alarm_l).forEach { v.setTextColor(it, sub) }
            v.setTextViewText(R.id.big, big); v.setTextViewText(R.id.small, small); v.setTextViewText(R.id.task, task); v.setTextViewText(R.id.alarm, alarm)
            v.setProgressBar(R.id.bar, 100, pct, false); v.setViewVisibility(R.id.bar, if (lim > 0) View.VISIBLE else View.GONE)
            fun go(page: String, n: Int) = PendingIntent.getActivity(c, n, Intent(c, MainActivity::class.java).putExtra("open", page).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            v.setOnClickPendingIntent(R.id.box, go("home", 91)); v.setOnClickPendingIntent(R.id.top, go("habits", 92)); v.setOnClickPendingIntent(R.id.alarm_row, go("alarm", 93))
            AppWidgetManager.getInstance(c).updateAppWidget(mine(c), v); shown = now
        }
    }
}
