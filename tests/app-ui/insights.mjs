// The sums behind «عاداتك». node tests/app-ui/insights.mjs
import "../../app-ui/stats.js"; import "../../app-ui/insights.js"; import assert from "node:assert/strict";
const I = globalThis.Insights, D = "2026-12-20", t = (h, m = 0, s = 0) => +new Date(2026, 11, 20, h, m, s); let n = 0; const ok = (a, b, m) => { assert.deepEqual(a, b, m); n++; };
const ig = "com.instagram.android", tl = { labels: { [ig]: "Instagram", w: "Word" }, stops: [t(7, 0)], segs: [[t(1), t(2), ig], [t(7, 4), t(7, 10), "w"], [t(9), t(9, 20), ig], [t(9, 21), t(9, 30), ig], [t(14), t(14, 30), ig], [t(25), t(25, 20), "w"]], sessions: [[t(7, 4), t(7, 10), "w"], [t(9), t(9, 0, 20), ig], [t(14), t(14, 30), ig]] };
const d = I.digest(tl, D, t(40));
ok([d.wake, d.last, d.unl, d.quick, d.alarm, d.after], [424, 1520, 3, 1, 420, 4], "day runs 4 to 4; 1:20 at night is the evening before"); ok(d.dis, [[540, 570], [840, 870]], "a minute away is the same stretch"); ok(d.first, { Word: 1, Instagram: 2 }); ok(d.done, true); ok(I.digest(tl, "2026-12-25", t(200)), null);
const pd = I.digest({ ...tl, pauses: [[t(9), ig, 0, "زهقان"], [t(10), ig, 1, "شغل"], [t(11), ig, 0, ""], [t(40), ig, 0, ""]] }, D, t(41)); ok(pd.pause, { asked: 3, left: 2, why: { "زهقان": 1, "شغل": 1 } }); ok(I.whole([{ day: D, data: pd }, { day: D, data: pd }], D).pause.left, 4);
const w = I.whole([{ day: D, data: d }, { day: D, data: { wake: 400, last: 1000, dis: [[600, 700]], done: true } }], D); ok([w.wake, w.last, w.after, w.dis.length], [400, 1520, 4, 3]);
ok(I.focus(w), { from: 870, to: 1520, min: 650 }); ok(I.focus({ wake: 400, last: 410, dis: [] }), null);
ok(I.streak({ a: 100, b: 3600, c: 3601, d: 50 }, ["a", "b", "c", "d"], 3600), 2); ok(I.streak({ a: 0 }, ["a"], 3600), 0, "no numbers is not a good day");
const S = globalThis.Stats, day = (i) => `2026-12-${String(i).padStart(2, "0")}`, rows = []; for (let i = 1; i <= 14; i++) rows.push({ device_id: "p", day: day(i), app_key: ig, app_label: "Instagram", seconds: i <= 7 ? 7200 : 3600 }, { device_id: "p", day: day(i), app_key: "w", app_label: "Word", seconds: i <= 7 ? 600 : 1800 + i });
const src = { me: "", mine: [], devices: [{ id: "p" }], usage: rows, stats: [] }, nowD = [14, 13, 12, 11, 10, 9, 8].map(day), wk = I.week(S.build(src, nowD, "all"), S.build(src, [1, 2, 3, 4, 5, 6, 7].map(day), "all"), nowD);
ok([Math.round(wk.avg), wk.was, wk.up.label, wk.best], [5411, 7800, "Word", day(8)]); ok(I.week(S.build(src, [day(1)], "all"), S.build(src, [day(2)], "all"), [day(1)]).have, 2);
const use = {}, tasks = {}, days = []; for (let i = 1; i <= 14; i++) { days.push(day(i)); use[day(i)] = i * 1000; tasks[day(i)] = i <= 7 ? 4 : 1; } const l = I.link(use, days, tasks, {}); ok([l.lo.tasks, l.hi.tasks, l.tasks, l.gym], [4, 1, 1, 0]); ok(I.link(use, days.slice(0, 9), tasks, {}).have, 9); ok(I.link(use, days, {}, {}).nothing, 1);
const k = I.locks(rows, [{ device_id: "p", key: ig, label: "Instagram", at: day(8) }, { device_id: "p", key: "w", label: "Word", at: day(13) }], day(14), (x) => x); ok([k.list[0].before, k.list[0].after, k.saved, k.wait, k.list.length], [7200, 3600, 3600, 1, 1]);
const quiet = [0, 1, 2].map(() => ({ wake: 480, last: 1400, dis: [[480, 600], [720, 1400]] })); ok(I.calm(quiet, Array(24).fill(0)).h, 10); ok(I.calm(quiet.slice(1), []), null);
console.log(n + " checks passed");
