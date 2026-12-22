package com.controlme.agent

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AppOpsManager
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.os.Process
import android.provider.Settings
import com.controlme.agent.service.Alarms
import com.controlme.agent.service.AppBlocker
import com.controlme.agent.service.UsageTracker
import org.json.JSONArray
import org.json.JSONObject

/** What the app needs from the phone's settings, in plain words. */
class Permissions(private val a: Activity, private val askNotifications: () -> Unit) {
    private val prefs = a.getSharedPreferences("controlme", Context.MODE_PRIVATE)
    private val pkg = Uri.parse("package:${a.packageName}")
    private val xiaomi = listOf("xiaomi", "redmi", "poco").any { Build.MANUFACTURER.lowercase().contains(it) }
    private val picky = xiaomi || listOf("oppo", "realme", "oneplus", "vivo", "huawei", "honor").any { Build.MANUFACTURER.lowercase().contains(it) }

    fun list(): JSONArray {
        val out = JSONArray()
        fun add(key: String, title: String, why: String, ok: Boolean, optional: Boolean = false) {
            out.put(JSONObject().put("key", key).put("title", title).put("why", why).put("ok", ok).put("optional", optional))
        }
        add("usage", "بيانات الاستخدام", "عشان نحسب وقت كل تطبيق", UsageTracker.hasAccess(a))
        add("overlay", "الظهور فوق التطبيقات", "عشان القفل والمنبّه يظهروا", Settings.canDrawOverlays(a))
        if (Build.VERSION.SDK_INT >= 33) add("notify", "الإشعارات", "عشان المنبّه ينبّهك", a.getSystemService(NotificationManager::class.java).areNotificationsEnabled())
        val full = Build.VERSION.SDK_INT < 34 || a.getSystemService(NotificationManager::class.java).canUseFullScreenIntent()
        if (!Alarms.canBeExact(a) || !full) add("alarm", "المنبّه", "عشان يرن في ميعاده بالظبط", false)
        if (xiaomi) add("lockscreen", "المنبّه على شاشة القفل", "فعّل «العرض على شاشة القفل» و«فتح نوافذ في الخلفية»", miuiOp(10020) && miuiOp(10021))
        val battery = a.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(a.packageName)
        add("battery", "الشغل في الخلفية", "عشان الموبايل ما يقفلوش", battery || (picky && prefs.getBoolean("battery_tried", false)))
        if (picky) add("autostart", "التشغيل التلقائي", "عشان يشتغل بعد ما الموبايل يتقفل ويتفتح", prefs.getBoolean("autostart_tried", false), true)
        add("sites", "المواقع اللي بتفتحها", "عشان التحليلات تقولك فتحت إيه على كروم. لو مقفول: معلومات التطبيق، النقط فوق، «السماح بالإعدادات المقيّدة»", AppBlocker.instance != null, true)
        return out
    }

    fun open(key: String) {
        when (key) {
            "usage" -> go(Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS, pkg), Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS))
            "sites" -> go(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
            "overlay" -> go(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, pkg))
            "notify" -> askNotifications()
            "alarm" -> if (Build.VERSION.SDK_INT >= 31 && !Alarms.canBeExact(a)) go(Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, pkg))
                else if (Build.VERSION.SDK_INT >= 34) go(Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, pkg))
            "lockscreen" -> go(Intent("miui.intent.action.APP_PERM_EDITOR")
                .setClassName("com.miui.securitycenter", "com.miui.permcenter.permissions.PermissionsEditorActivity").putExtra("extra_pkgname", a.packageName))
            "battery" -> { prefs.edit().putBoolean("battery_tried", true).apply(); battery() }
            "autostart" -> { prefs.edit().putBoolean("autostart_tried", true).apply(); autostart() }
        }
    }

    fun notificationSettings() = go(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, a.packageName))

    private fun go(vararg i: Intent) {
        for (x in i.toList() + Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, pkg)) if (runCatching { a.startActivity(x) }.isSuccess) return
    }

    @SuppressLint("BatteryLife")
    private fun battery() = go(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, pkg), Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))

    private fun autostart() = go(
        Intent().setClassName("com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity"),
        Intent().setClassName("com.coloros.safecenter", "com.coloros.safecenter.permission.startup.StartupAppListActivity"),
        Intent().setClassName("com.oppo.safe", "com.oppo.safe.permission.startup.StartupAppListActivity"),
        Intent().setClassName("com.vivo.permissionmanager", "com.vivo.permissionmanager.activity.BgStartUpManagerActivity"),
        Intent().setClassName("com.huawei.systemmanager", "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity"))

    /** Xiaomi's own switches; there is no public way to read them. Unknown = fine. */
    private fun miuiOp(op: Int): Boolean = runCatching {
        val m = AppOpsManager::class.java.getMethod("checkOpNoThrow", Int::class.javaPrimitiveType, Int::class.javaPrimitiveType, String::class.java)
        (m.invoke(a.getSystemService(AppOpsManager::class.java), op, Process.myUid(), a.packageName) as Int) == AppOpsManager.MODE_ALLOWED
    }.getOrDefault(true)
}
