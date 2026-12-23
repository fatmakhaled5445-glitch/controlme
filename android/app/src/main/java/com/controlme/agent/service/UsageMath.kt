package com.controlme.agent.service

/**
 * The screen-time arithmetic, with no Android types in it, so it can be
 * unit-tested on any machine (tests/android/UsageMathTest.kt).
 *
 * An app is "in use" while at least one of its screens (activities) is
 * resumed and the display is on and unlocked. Screens are tracked one by
 * one: moving from screen A to screen B of the same app can report
 * "B resumed" before "A paused", and counting per app alone then stopped
 * the clock while the user was still inside the app.
 */
object UsageMath {

    // android.app.usage.UsageEvents.Event values (stable public API).
    const val RESUMED = 1
    const val PAUSED = 2
    const val SCREEN_ON = 15
    const val SCREEN_OFF = 16
    const val LOCKED = 17
    const val UNLOCKED = 18
    const val STOPPED = 23
    const val SHUTDOWN = 26
    const val STARTUP = 27
    /** The most one opening of an alarm app counts for. */
    const val RING_MS = 2 * 60_000L

    data class Ev(val time: Long, val type: Int, val pkg: String = "", val cls: String = "")

    data class Result(
        val seconds: Map<String, Long>,
        val opens: Map<String, Int>,
        val hourly: List<Int>,
        val unlocks: Int,
        val screenOns: Int,
        val firstUseMs: Long,
        val lastUseMs: Long
    )

    /** From unlocking the phone to its screen going off, and the first app opened. */
    class Look(val from: Long, var to: Long, var first: String)

    fun looks(events: Sequence<Ev>, end: Long, excluded: (String) -> Boolean): List<Look> {
        val out = ArrayList<Look>(); var open: Look? = null
        // A phone with no lock screen never reports an unlock: there the
        // screen going on counts, if an app was really opened.
        val start = if (events.any { it.type == UNLOCKED }) UNLOCKED else SCREEN_ON
        for (ev in events) when (ev.type) {
            start -> if (open == null) open = Look(ev.time, 0L, "")
            RESUMED -> open?.let { if (it.first.isEmpty() && ev.pkg.isNotEmpty() && !excluded(ev.pkg)) it.first = ev.pkg }
            SCREEN_OFF, LOCKED, SHUTDOWN, STARTUP -> open?.let { it.to = ev.time; if (ev.type != STARTUP && it.to - it.from >= 1_000L) out.add(it); open = null }
        }
        open?.let { it.to = end; if (end - it.from >= 30_000L) out.add(it) } // looking at it now: not a quick look yet
        return if (start == UNLOCKED) out else out.filter { it.first.isNotEmpty() }
    }

    /** [events] in time order; they may start before [start] so an app
     *  already open at midnight counts from midnight. */
    fun compute(events: Sequence<Ev>, start: Long, end: Long, excluded: (String) -> Boolean, midnight: Long = start, rings: (String) -> Boolean = { false }, onUse: ((String, Long, Long) -> Unit)? = null): Result {
        val screens = HashMap<String, MutableSet<String>>() // pkg -> resumed screens
        val openAt = HashMap<String, Long>()
        val lastCloseAt = HashMap<String, Long>()
        val totals = HashMap<String, Long>()
        val opens = HashMap<String, Int>()
        val hourlyMs = LongArray(24)
        var unlocks = 0
        var screenOns = 0
        var first = 0L
        var last = 0L
        var prevTime = 0L

        fun addHours(from: Long, to: Long) {
            for (h in 0 until 24) {
                val hs = midnight + h * 3_600_000L
                val overlap = minOf(to, hs + 3_600_000L) - maxOf(from, hs)
                if (overlap > 0) hourlyMs[h] += overlap
            }
        }
        fun close(pkg: String, at: Long) {
            screens.remove(pkg)
            val from = maxOf(openAt.remove(pkg) ?: return, start)
            // An alarm rings with its own screen open, for an hour if nobody
            // wakes up: that is not somebody using the phone.
            val to = minOf(at, end, if (rings(pkg)) from + RING_MS else Long.MAX_VALUE)
            lastCloseAt[pkg] = minOf(at, end)
            if (to <= from || excluded(pkg)) return
            totals[pkg] = (totals[pkg] ?: 0L) + (to - from)
            addHours(from, to)
            onUse?.invoke(pkg, from, to)
            if (to > last) last = to
            if (first == 0L || from < first) first = from
        }
        fun closeAll(at: Long) = openAt.keys.toList().forEach { close(it, at) }

        for (ev in events) {
            val inDay = ev.time >= start
            when (ev.type) {
                SCREEN_ON -> if (inDay) screenOns++
                UNLOCKED -> if (inDay) unlocks++
                SCREEN_OFF, LOCKED, SHUTDOWN -> closeAll(ev.time)
                // The phone went off without a goodbye (empty battery):
                // whatever was open ended at the last sign of life, not now.
                STARTUP -> closeAll(prevTime)
                RESUMED -> if (ev.pkg.isNotEmpty()) {
                    screens.getOrPut(ev.pkg) { mutableSetOf() }.add(ev.cls)
                    if (!openAt.containsKey(ev.pkg)) {
                        openAt[ev.pkg] = ev.time
                        if (inDay && !excluded(ev.pkg)) {
                            // Leaving for under 2 s is the same opening.
                            val away = lastCloseAt[ev.pkg]?.let { ev.time - it }
                            if (away == null || away > 2_000L) opens[ev.pkg] = (opens[ev.pkg] ?: 0) + 1
                        }
                    }
                }
                PAUSED, STOPPED -> {
                    val open = screens[ev.pkg]
                    if (open != null && open.remove(ev.cls) && open.isEmpty()) close(ev.pkg, ev.time)
                }
            }
            prevTime = ev.time
        }
        closeAll(end)

        return Result(
            seconds = totals.mapValues { it.value / 1000L },
            opens = opens,
            hourly = hourlyMs.map { (it / 1000L).toInt().coerceIn(0, 3600) },
            unlocks = unlocks, screenOns = screenOns,
            firstUseMs = first, lastUseMs = last
        )
    }
}
