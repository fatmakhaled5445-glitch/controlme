package com.controlme.agent.service

import android.content.Context
import android.content.pm.ApplicationInfo

/**
 * Groups apps into a few plain categories for the usage screens. Uses the
 * category the app declares to Android when there is one, then well-known
 * package names. The dashboard uses the same keyword list, so both sides
 * show the same groups. Unknown apps fall into "تانية" (other); nothing is
 * guessed from app content.
 */
object AppCategories {

    enum class Category(val label: String) {
        SOCIAL("سوشيال ميديا"),
        VIDEO("فيديو وأفلام"),
        GAMES("ألعاب"),
        MESSAGING("رسايل ومكالمات"),
        BROWSER("تصفح"),
        LEARNING("مذاكرة وشغل"),
        SHOPPING("تسوق"),
        OTHER("تانية");
    }

    /** Distracting by default in focus sessions and insights. */
    val DISTRACTING = setOf(Category.SOCIAL, Category.VIDEO, Category.GAMES, Category.SHOPPING)

    private val KEYWORDS: List<Pair<Category, List<String>>> = listOf(
        Category.MESSAGING to listOf("whatsapp", "telegram", "messenger", "messaging", "signal", "viber",
            "imo", "skype", "android.dialer", "contacts", "com.google.android.apps.messaging", "mms", "line."),
        Category.SOCIAL to listOf("facebook.katana", "facebook.lite", "instagram", "twitter", "com.x.", "snapchat",
            "musically", "tiktok", "zhiliaoapp", "pinterest", "reddit", "threads", "linkedin", "tumblr", "likee", "bigo"),
        Category.VIDEO to listOf("youtube", "netflix", "shahid", "watchit", "osn", "primevideo", "disney", "twitch",
            "vimeo", "mxtech", "videoplayer", "anghami", "spotify", "soundcloud", "music"),
        Category.GAMES to listOf("game", "pubg", "tencent.ig", "freefire", "dts.freefire", "supercell", "roblox",
            "minecraft", "mojang", "king.", "miniclip", "activision", "garena", "ea.gp", "rockstar", "ludo", "candy"),
        Category.BROWSER to listOf("chrome", "browser", "firefox", "opera", "brave", "duckduckgo", "edge", "sbrowser"),
        Category.LEARNING to listOf("classroom", "docs", "sheets", "slides", "office", "word", "excel", "powerpoint",
            "notion", "evernote", "keep", "drive", "duolingo", "coursera", "udemy", "khan", "quizlet", "zoom", "teams",
            "meet", "calendar", "gmail", "outlook", "pdf", "notes", "todo", "trello", "slack", "photomath", "brainly"),
        Category.SHOPPING to listOf("amazon", "noon", "jumia", "aliexpress", "shein", "temu", "talabat", "olx", "dubizzle")
    )

    fun ofPackage(pkg: String): Category {
        val p = pkg.lowercase()
        for ((cat, words) in KEYWORDS) if (words.any { p.contains(it) }) return cat
        return Category.OTHER
    }

    private val cache = HashMap<String, Category>()

    /** Category of an installed app (declared category first, then name). */
    fun of(context: Context, pkg: String): Category = synchronized(cache) {
        cache.getOrPut(pkg) {
            val byName = ofPackage(pkg)
            if (byName != Category.OTHER) return@getOrPut byName
            val declared = runCatching { context.packageManager.getApplicationInfo(pkg, 0).category }
                .getOrDefault(ApplicationInfo.CATEGORY_UNDEFINED)
            when (declared) {
                ApplicationInfo.CATEGORY_GAME -> Category.GAMES
                ApplicationInfo.CATEGORY_VIDEO, ApplicationInfo.CATEGORY_AUDIO -> Category.VIDEO
                ApplicationInfo.CATEGORY_SOCIAL -> Category.SOCIAL
                ApplicationInfo.CATEGORY_PRODUCTIVITY -> Category.LEARNING
                ApplicationInfo.CATEGORY_NEWS -> Category.BROWSER
                else -> Category.OTHER
            }
        }
    }
}
