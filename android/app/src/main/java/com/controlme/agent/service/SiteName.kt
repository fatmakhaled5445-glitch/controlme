package com.controlme.agent.service

/** "https://www.YouTube.com/watch?v=1" -> "youtube.com"; anything that is not
 *  a web address (a search being typed, a browser page) -> null. The Windows
 *  app has the same rule in SiteNames.cs. */
object SiteName {
    private val HOST = Regex("^([\\p{L}\\p{N}_-]+\\.)+[\\p{L}][\\p{L}\\p{N}-]+$")
    private val SCHEME = Regex("^([a-z][a-z0-9+.-]*)://", RegexOption.IGNORE_CASE)
    fun of(text: String?): String? {
        var s = (text ?: return null).trim { it.isWhitespace() || it in '\u200e'..'\u200f' || it in '\u202a'..'\u202e' || it in '\u2066'..'\u2069' }
        SCHEME.find(s)?.let { m -> if (m.groupValues[1].lowercase() !in setOf("http", "https")) return null; s = s.substring(m.value.length) }
        s = s.split('/', '?', '#', limit = 2)[0].substringAfterLast('@').substringBefore(':').lowercase()
        if (!HOST.matches(s) || s.length > 120) return null
        return s.removePrefix("www.").removePrefix("m.")
    }
}
