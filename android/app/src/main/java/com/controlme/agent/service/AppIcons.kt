package com.controlme.agent.service

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.util.Base64
import java.io.ByteArrayOutputStream

/**
 * Renders an installed app's launcher icon to a small base64 PNG, so the
 * dashboard and the Windows analytics can show the real icon next to the
 * app's screen time instead of a coloured letter. Cosmetic only.
 */
object AppIcons {
    private const val SIZE = 96   // px — small, crisp on list rows

    /** Base64 (no-wrap) PNG of [pkg]'s icon, or null if it can't be loaded. */
    fun pngFor(context: Context, pkg: String): String? = runCatching {
        val d = context.packageManager.getApplicationIcon(pkg)
        val bmp = Bitmap.createBitmap(SIZE, SIZE, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bmp)
        d.setBounds(0, 0, SIZE, SIZE)
        d.draw(canvas)
        val out = ByteArrayOutputStream()
        bmp.compress(Bitmap.CompressFormat.PNG, 100, out)
        bmp.recycle()
        Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
    }.getOrNull()
}
