// Run: bash tests/android/run.sh   (needs kotlinc; no Android SDK)
import com.controlme.agent.service.UsageMath as M
import com.controlme.agent.service.UsageMath.Ev

private const val MIN = 60_000L
private const val H = 60 * MIN
private var failed = 0
private fun check(name: String, got: Any?, want: Any?) {
    if (got == want) println("ok   $name") else { failed++; println("FAIL $name: got $got, want $want") }
}
private fun run(vararg e: Ev, end: Long = 24 * H, skip: (String) -> Boolean = { false }) =
    M.compute(e.asSequence(), 0L, end, skip)

fun main() {
    // One app, ten minutes.
    check("simple", run(Ev(H, M.RESUMED, "a", "A"), Ev(H + 10 * MIN, M.PAUSED, "a", "A")).seconds["a"], 600L)

    // Next screen opens BEFORE the previous one pauses: still in the app.
    val overlap = run(
        Ev(H, M.RESUMED, "a", "A"), Ev(H + MIN, M.RESUMED, "a", "B"), Ev(H + MIN + 50, M.PAUSED, "a", "A"),
        Ev(H + 20 * MIN, M.PAUSED, "a", "B"))
    check("screen change inside an app keeps counting", overlap.seconds["a"], 1200L)
    check("screen change is not a new open", overlap.opens["a"], 1)

    // Quick looks at the phone.
    val looks = M.looks(sequenceOf(Ev(H, M.UNLOCKED), Ev(H + 1000, M.RESUMED, "home", "H"), Ev(H + 2000, M.RESUMED, "a", "A"), Ev(H + 9000, M.SCREEN_OFF),
        Ev(2 * H, M.UNLOCKED), Ev(2 * H + 1000, M.RESUMED, "b", "B"), Ev(2 * H + 5 * MIN, M.SCREEN_OFF), Ev(3 * H, M.SCREEN_OFF)), 4 * H) { it == "home" }
    check("two looks", looks.map { listOf(it.to - it.from, it.first) }, listOf(listOf(9000L, "a"), listOf(5 * MIN, "b")))
    check("no lock screen", M.looks(sequenceOf(Ev(H, M.SCREEN_ON), Ev(H + 1000, M.RESUMED, "a", "A"), Ev(H + 9000, M.SCREEN_OFF), Ev(2 * H, M.SCREEN_ON), Ev(2 * H + 5000, M.SCREEN_OFF)), 4 * H) { false }.map { it.first }, listOf("a"))
    val used = ArrayList<List<Any>>(); M.compute(sequenceOf(Ev(H, M.RESUMED, "a", "A"), Ev(H + MIN, M.PAUSED, "a", "A")), 0L, 24 * H, { false }) { p, a, b -> used.add(listOf(p, a, b)) }
    check("stretches of use", used, listOf(listOf("a", H, H + MIN)))

    // A lost PAUSED is covered by STOPPED.
    check("stopped closes", run(Ev(H, M.RESUMED, "a", "A"), Ev(H + 5 * MIN, M.STOPPED, "a", "A")).seconds["a"], 300L)
    check("late stop of an old screen does not close",
        run(Ev(H, M.RESUMED, "a", "A"), Ev(H + MIN, M.PAUSED, "a", "A"), Ev(H + MIN, M.RESUMED, "a", "B"),
            Ev(H + 2 * MIN, M.STOPPED, "a", "A"), Ev(H + 10 * MIN, M.PAUSED, "a", "B")).seconds["a"], 600L)

    // Display off = not in use.
    check("screen off", run(Ev(H, M.RESUMED, "a", "A"), Ev(H + 3 * MIN, M.SCREEN_OFF), Ev(3 * H, M.PAUSED, "a", "A")).seconds["a"], 180L)

    // Battery died with an app open, phone back 5 hours later.
    check("battery died", run(Ev(H, M.RESUMED, "a", "A"), Ev(H + 2 * MIN, M.UNLOCKED), Ev(6 * H, M.STARTUP)).seconds["a"], 120L)

    // Open across midnight counts from midnight only.
    check("midnight", run(Ev(-10 * MIN, M.RESUMED, "a", "A"), Ev(10 * MIN, M.PAUSED, "a", "A")).seconds["a"], 600L)

    // Still open now.
    check("open now", run(Ev(H, M.RESUMED, "a", "A"), end = H + 7 * MIN).seconds["a"], 420L)

    // An alarm that rang for 50 minutes is not 50 minutes of use.
    val rang = M.compute(sequenceOf(Ev(7 * H, M.RESUMED, "alarm", "Ring"), Ev(7 * H + 50 * MIN, M.PAUSED, "alarm", "Ring"),
        Ev(8 * H, M.RESUMED, "alarm", "List"), Ev(8 * H + MIN, M.PAUSED, "alarm", "List")), 0L, 24 * H, { false }, rings = { it == "alarm" })
    check("a ringing alarm counts two minutes at most", rang.seconds["alarm"], 180L)
    check("and the hours agree", rang.hourly.sum(), 180)

    // Launcher time is not app time; per-app sum equals the hourly sum.
    val day = run(
        Ev(H, M.RESUMED, "home", "L"), Ev(H + MIN, M.PAUSED, "home", "L"),
        Ev(H + MIN, M.RESUMED, "a", "A"), Ev(H + 90 * MIN, M.PAUSED, "a", "A"),
        Ev(H + 90 * MIN, M.RESUMED, "b", "B"), Ev(H + 100 * MIN, M.PAUSED, "b", "B"), skip = { it == "home" })
    check("launcher skipped", day.seconds["home"], null)
    check("apps sum == hours sum", day.seconds.values.sum(), day.hourly.sum().toLong())
    check("first use", day.firstUseMs, H + MIN)

    if (failed > 0) { println("$failed failed"); kotlin.system.exitProcess(1) }
    println("all passed")
}
