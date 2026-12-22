// «عاداتك»: what the numbers say about habits. No drawing in here, so it can
// be tested. A day runs from 4 in the morning to 4 the next morning, so using
// the phone at 1 at night belongs to the evening before.
(function (root) {
  "use strict";
  const MIN = 60000, H4 = 240, Stats = root.Stats;
  const at0 = (day) => +new Date(day + "T00:00:00"), next = (day, n) => { const d = new Date(day + "T12:00:00"); d.setDate(d.getDate() + n); return +new Date(d.getFullYear(), d.getMonth(), d.getDate(), 4); };
  const avg = (a) => a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0;
  function join(list, gap) {
    const out = []; [...list].sort((a, b) => a[0] - b[0]).forEach(([s, e]) => { const l = out[out.length - 1]; if (l && s - l[1] <= gap) l[1] = Math.max(l[1], e); else out.push([s, e]); });
    return out;
  }
  // One day of one device, small enough to keep on the server.
  // tl: {segs: [[from, to, key]], sessions: [[unlocked, locked, first key]], stops: [alarm switched off], labels}
  function digest(tl, day, now) {
    const a = next(day, 0), b = next(day, 1), zero = at0(day), name = (k) => (tl.labels || {})[k] || k;
    const segs = tl.segs.filter((s) => s[0] >= a && s[0] < b); if (!segs.length) return null;
    const m = (t) => Math.round((t - zero) / 6000) / 10; // minutes from midnight; after 24:00 it is the night
    const sess = (tl.sessions || []).filter((s) => s[0] >= a && s[0] < b), first = {};
    sess.forEach((s) => { if (s[2]) first[name(s[2])] = (first[name(s[2])] || 0) + 1; });
    const stop = (tl.stops || []).find((t) => t >= a && t < a + 10 * 60 * MIN), after = stop && segs.find((s) => s[0] >= stop - 5000);
    const asked = (tl.pauses || []).filter((p) => p[0] >= a && p[0] < b), why = {}; asked.forEach((p) => { if (p[3]) why[p[3]] = (why[p[3]] || 0) + 1; });
    const dis = segs.filter((s) => s[1] - s[0] >= 5000 && ["social", "games"].includes(Stats.groupOf(s[2], name(s[2]))[0])).map((s) => [m(s[0]), m(s[1])]);
    return { wake: m(Math.min(...segs.map((s) => s[0]))), last: m(Math.max(...segs.map((s) => Math.min(s[1], b)))), unl: sess.length, quick: sess.filter((s) => s[1] - s[0] < 30000).length, first,
      ...(stop ? { alarm: m(stop), after: after ? Math.max(0, m(after[0]) - m(stop)) : null } : {}), ...(asked.length ? { pause: { asked: asked.length, left: asked.filter((p) => !p[2]).length, why } } : {}), dis: join(dis, 2).slice(0, 300), done: now >= b };
  }
  // The same day on all devices.
  function whole(rows, day) {
    const l = rows.filter((r) => r.day === day && r.data && r.data.wake != null).map((r) => r.data); if (!l.length) return null;
    const first = {}; l.forEach((x) => Object.entries(x.first || {}).forEach(([k, n]) => { first[k] = (first[k] || 0) + n; }));
    const pause = { asked: 0, left: 0, why: {} }; l.forEach((x) => { if (x.pause) { pause.asked += x.pause.asked; pause.left += x.pause.left; Object.entries(x.pause.why || {}).forEach(([k, n]) => { pause.why[k] = (pause.why[k] || 0) + n; }); } });
    const rang = l.find((x) => x.after != null);
    return { day, wake: Math.min(...l.map((x) => x.wake)), last: Math.max(...l.map((x) => x.last)), pause, unl: l.reduce((a, x) => a + (x.unl || 0), 0), quick: l.reduce((a, x) => a + (x.quick || 0), 0), first, after: rang ? rang.after : null, dis: join(l.flatMap((x) => x.dis || []), 0), done: l.every((x) => x.done) };
  }
  // Longest stretch between first and last use without social media or games.
  function focus(w) {
    let best = [0, 0], from = w.wake; [...w.dis, [w.last, w.last]].forEach(([s, e]) => { if (s - from > best[1] - best[0]) best = [from, s]; from = Math.max(from, e); });
    return best[1] - best[0] >= 15 ? { from: best[0], to: best[1], min: best[1] - best[0] } : null;
  }
  // The two hours in a row with the least social media and games, over some days.
  function calm(days, hourly) {
    if (days.length < 3) return null; let best = null;
    for (let h = 7; h < 23; h++) {
      const on = days.filter((d) => d.wake <= h * 60 && d.last >= (h + 2) * 60); if (on.length < 3) continue;
      const dis = avg(on.map((d) => d.dis.reduce((a, [s, e]) => a + Math.max(0, Math.min(e, (h + 2) * 60) - Math.max(s, h * 60)), 0))), score = dis * 1000 - (hourly[h] + hourly[h + 1]) / 60;
      if (!best || score < best.score) best = { h, dis, score };
    }
    return best;
  }
  // Days in a row, ending yesterday, inside the goal. A day with no numbers ends it.
  function streak(perDay, days, goal) { let n = 0; for (const d of days) { if (perDay[d] >= 60 && perDay[d] <= goal) n++; else break; } return n; }
  // This week against the one before it, per day, so a missing day does not lie.
  function week(now, before, days) {
    if (now.active < 4 || before.active < 4) return { have: now.active + before.active };
    const a = now.total / now.active, b = before.total / before.active, was = new Map(before.apps.map((x) => [x.label.toLowerCase(), x.sec / before.active]));
    const up = now.apps.map((x) => ({ label: x.label, more: x.sec / now.active - (was.get(x.label.toLowerCase()) || 0) })).sort((x, y) => y.more - x.more)[0];
    const best = days.filter((d) => now.perDay[d] >= 60).sort((x, y) => now.perDay[x] - now.perDay[y])[0];
    return { avg: a, was: b, up: up && up.more >= 300 ? up : null, best, bestSec: now.perDay[best] };
  }
  // Tasks and workouts on the days with less screen time against the days with more.
  function link(perDay, days, tasks, gym) {
    const l = days.filter((d) => perDay[d] >= 600).sort((a, b) => perDay[a] - perDay[b]); if (l.length < 14) return { have: l.length };
    if (!l.some((d) => tasks[d] || gym[d])) return { have: l.length, nothing: 1 };
    const half = Math.floor(l.length / 2), lo = l.slice(0, half), hi = l.slice(-half), side = (x) => ({ use: avg(x.map((d) => perDay[d])), tasks: avg(x.map((d) => tasks[d] || 0)), gym: x.filter((d) => gym[d]).length });
    const L = side(lo), H = side(hi), far = (a, b, least) => Math.abs(a - b) >= Math.max(least, .25 * Math.max(a, b));
    return { lo: L, hi: H, n: half, tasks: far(L.tasks, H.tasks, .5) ? Math.sign(L.tasks - H.tasks) : 0, gym: far(L.gym, H.gym, 2) ? Math.sign(L.gym - H.gym) : 0 };
  }
  // Time in an app per day, before and after it was locked.
  // rows: usage rows; locks: [{device_id, key, label, at: ISO}]; today: "2026-…"
  function locks(rows, list, today, dayOf) {
    const seen = new Map(), days = {}, sec = {}; let wait = 0;
    rows.forEach((u) => { (days[u.device_id] = days[u.device_id] || new Set()).add(u.day); const k = u.device_id + "|" + u.app_key + "|" + u.day; sec[k] = (sec[k] || 0) + u.seconds; });
    list.forEach((l) => { const k = l.device_id + "|" + l.key; if (!seen.has(k) || l.at < seen.get(k).at) seen.set(k, l); });
    const out = new Map();
    seen.forEach((l) => {
      const d0 = dayOf(l.at), all = [...(days[l.device_id] || [])].sort(), of = (d) => sec[l.device_id + "|" + l.key + "|" + d] || 0;
      const b = all.filter((d) => d < d0).slice(-7), a = all.filter((d) => d > d0 && d < today).slice(-7);
      if (a.length < 3) { wait++; return; } if (b.length < 3) return;
      const o = out.get(l.label.toLowerCase()) || { label: l.label, before: 0, after: 0 }; o.before += avg(b.map(of)); o.after += avg(a.map(of)); out.set(l.label.toLowerCase(), o);
    });
    const res = [...out.values()].filter((x) => x.before >= 60).sort((x, y) => (y.before - y.after) - (x.before - x.after));
    return { list: res, saved: res.reduce((a, x) => a + x.before - x.after, 0), wait };
  }
  root.Insights = { digest, whole, focus, calm, streak, week, link, locks, avg, H4 };
})(typeof window === "undefined" ? globalThis : window);
