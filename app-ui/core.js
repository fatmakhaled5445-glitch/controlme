// The part with no screens: talking to the phone/computer, signing in, and
// keeping the user's data on the device first and on the server second, so
// everything works offline and nothing typed is lost.
(function () {
  "use strict";
  // ---- bridge to the native app: native(name, args) -> Promise --------------
  const waiting = new Map(), listeners = {}; let seq = 0;
  const port = window.CMNative ? (m) => window.CMNative.post(m)
    : window.chrome && window.chrome.webview ? (m) => window.chrome.webview.postMessage(m) : null;
  function native(name, args) {
    if (!port) return Promise.resolve(null);
    const id = ++seq;
    return new Promise((done) => {
      waiting.set(id, done);
      setTimeout(() => { if (waiting.delete(id)) done(null); }, name === "update" ? 9e5 : name === "link.finish" ? 60000 : 20000);
      port(JSON.stringify({ id, name, args: args || {} }));
    });
  }
  function on(name, fn) { (listeners[name] = listeners[name] || []).push(fn); }

  // ---- account ----------------------------------------------------------------
  let cfg = { url: "", anon: "" }, session = null, refreshing = null;
  const lsGet = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
  const lsSet = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };
  function saveSession(s) {
    session = s;
    if (port) native("session.set", { session: s ? JSON.stringify(s) : "" }); else lsSet("mh:session", s);
  }
  async function auth(path, body) {
    let r;
    try { r = await fetch(cfg.url + "/auth/v1/" + path, { method: "POST", headers: { apikey: cfg.anon, "Content-Type": "application/json" }, body: JSON.stringify(body) }); }
    catch { return { ok: false, net: true, error: "مفيش نت. جرّب تاني لما النت يرجع." }; }
    const j = await r.json().catch(() => ({}));
    if (r.ok) return { ok: true, j };
    const code = j.error_code || "", m = String(j.error_description || j.msg || j.message || "");
    const error = r.status === 429 ? "محاولات كتير. استنى دقيقة وجرّب تاني."
      : /already|exists/i.test(code + m) ? "الإيميل ده عليه حساب. دوس «عندي حساب»."
      : /confirm/i.test(code + m) ? "افتح الإيميل ودوس على لينك التأكيد، وبعدين ادخل."
      : /weak|password should/i.test(code + m) ? "الباسورد ضعيف. خليه 8 حروف على الأقل."
      : /email.*invalid|validate email/i.test(m) ? "الإيميل مكتوب غلط."
      : /invalid/i.test(code + m) ? "الإيميل أو الباسورد غلط." : "حصلت مشكلة. جرّب تاني.";
    return { ok: false, error, status: r.status };
  }
  const toSession = (j) => ({ access: j.access_token, refresh: j.refresh_token, uid: j.user.id, email: j.user.email, exp: Date.now() + (j.expires_in || 3600) * 1000 });
  async function signIn(email, password, create) {
    const r = await auth(create ? "signup" : "token?grant_type=password", { email: email.trim(), password });
    if (!r.ok) return r;
    if (!r.j.access_token) return { ok: false, confirm: true, error: "بعتنالك إيميل. دوس على اللينك اللي فيه، وبعدين ارجع ادخل." };
    saveSession(toSession(r.j)); load(); return { ok: true };
  }
  // One refresh at a time: Supabase treats a reused refresh token as theft.
  function refresh() {
    return refreshing || (refreshing = (async () => {
      const r = await auth("token?grant_type=refresh_token", { refresh_token: session.refresh });
      if (r.ok) { const s = toSession(r.j); saveSession({ ...session, ...s, uid: s.uid || session.uid }); return true; }
      if (r.status >= 400 && r.status < 500 && r.status !== 429) { session.dead = true; emit(); }
      return false;
    })().finally(() => { refreshing = null; }));
  }
  function signOut() {
    if (session) fetch(cfg.url + "/auth/v1/logout?scope=local", { method: "POST", headers: { apikey: cfg.anon, Authorization: "Bearer " + session.access } }).catch(() => {});
    if (session) lsSet("mh:" + session.uid, null);
    saveSession(null); db = {}; outbox = []; extra = {};
  }
  // -> {ok, status, data}. status 0 = no network.
  async function api(method, path, body, prefer) {
    if (!session) return { ok: false, status: 401 };
    if (session.exp < Date.now() + 30000 && !(await refresh())) return { ok: false, status: session && session.dead ? 401 : 0 };
    const go = () => fetch(cfg.url + path, { method, headers: { apikey: cfg.anon, Authorization: "Bearer " + session.access, "Content-Type": "application/json", ...(prefer ? { Prefer: prefer } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    try {
      let r = await go();
      if (r.status === 401 && await refresh()) r = await go();
      const text = await r.text(); let data = null; try { data = text ? JSON.parse(text) : null; } catch { /* not json */ }
      return { ok: r.ok, status: r.status, data };
    } catch { return { ok: false, status: 0 }; }
  }
  // The server hands over 1000 rows at most per answer.
  async function pages(path) {
    let all = [];
    for (let i = 0; i < 12; i++) { const r = await api("GET", `${path}&limit=1000&offset=${i * 1000}`); if (!r.ok || !Array.isArray(r.data)) return r; all = all.concat(r.data); if (r.data.length < 1000) break; }
    return { ok: true, status: 200, data: all };
  }
  const STATS = "device_id,day,unlocks,first_use,last_use,hourly,opens,blocked";
  // Days 7 to 59 back, only for the statistics page: they no longer change.
  let old = { at: 0, uid: "", usage: [], stats: [], tasks: [], gym: [] };
  async function history() {
    if (!session || (old.uid === session.uid && Date.now() - old.at < 36e5)) return false;
    const uid = session.uid, q = `&day=gte.${ago(59)}&day=lt.${ago(6)}`;
    const [u, s, k, g] = await Promise.all([pages("/rest/v1/usage_daily?select=device_id,day,app_key,app_label,seconds" + q + "&order=day.desc,device_id,app_key"), pages(`/rest/v1/usage_day_stats?select=${STATS}${q}&order=day.desc,device_id`),
      pages(`/rest/v1/tasks?select=done_at&done=is.true&done_at=gte.${ago(31)}&order=done_at`), api("GET", `/rest/v1/fit_workout_sessions?select=day,finished_at&day=gte.${ago(31)}`)]);
    if (!u.ok || !s.ok || !session || session.uid !== uid) return false;
    old = { at: Date.now(), uid, usage: u.data, stats: s.data, tasks: k.ok ? k.data : [], gym: g.ok && Array.isArray(g.data) ? g.data : [] }; return true;
  }
  const rpc = (fn, args) => api("POST", "/rest/v1/rpc/" + fn, args || {});

  // ---- data: local first --------------------------------------------------------
  const iso = (d) => d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  const today = () => iso(new Date());
  const ago = (n) => { const d = new Date(); d.setHours(12); d.setDate(d.getDate() - n); return iso(d); };
  const TABLES = {
    tasks: () => `select=id,title,done,done_at,sort,due,remind_min,repeat,created_at&or=(done.is.false,done_at.gte.${ago(2)})&order=created_at&limit=500`,
    notes: () => "select=id,title,body,pinned,created_at,updated_at&order=updated_at.desc&limit=500",
    alarms: () => "select=*&order=hour,minute",
    usage_goals: () => "select=id,minutes,created_at,updated_at&order=created_at",
    user_prefs: () => "select=id,evening_on,evening_min,goal_on,water_on,water_cups,rest_sec,created_at&order=created_at",
    app_pauses: () => "select=id,label,keys,created_at&order=created_at&limit=100",
    shop_items: () => "select=id,name,done,created_at&order=created_at&limit=300",
    fit_workout_plans: () => "select=id,name,status&status=eq.active&order=created_at&limit=1",
    fit_workout_days: () => "select=id,plan_id,weekday,title,kind&limit=100",
    fit_workout_exercises: () => "select=id,workout_day_id,name_cache,sets,reps,weight,duration_sec,sort,created_at&order=sort,created_at&limit=500",
    fit_workout_sessions: () => `select=id,plan_id,workout_day_id,day,finished_at,started_at&day=gte.${ago(60)}&order=day.desc&limit=200`,
    fit_session_sets: () => `select=id,session_id,exercise_name,set_index,done,actual_reps,actual_weight,created_at&created_at=gte.${ago(60)}&order=created_at.desc&limit=1000`,
    fit_meals: () => "select=id,name,category,weekday,created_at&order=created_at&limit=500",
    fit_food_logs: () => `select=id,day,meal_category,name,logged_at&day=gte.${ago(8)}&order=logged_at`,
    fit_water_logs: () => `select=id,day,ml,logged_at&day=gte.${ago(1)}&order=logged_at`,
  };
  let db = {}, outbox = [], extra = {}, busy = false, again = false, online = true, saveTimer = 0;
  const changed = []; const emit = () => changed.forEach((f) => f());
  function load() {
    const s = session && lsGet("mh:" + session.uid) || {};
    db = s.db || {}; outbox = s.outbox || []; extra = s.extra || {};
    for (const t in TABLES) db[t] = db[t] || [];
  }
  function keep(now) {
    clearTimeout(saveTimer);
    const write = () => session && lsSet("mh:" + session.uid, { db, outbox, extra });
    if (now) write(); else saveTimer = setTimeout(write, 300);
  }
  const uuid = () => crypto.randomUUID ? crypto.randomUUID() : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) => (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16));
  function add(table, row) {
    const r = { id: uuid(), ...row };
    db[table].push({ created_at: new Date().toISOString(), ...r });
    outbox.push({ m: "POST", t: table, id: r.id, b: { ...r, owner_id: session.uid } });
    keep(true); emit(); sync(); return r;
  }
  function patch(table, id, change) {
    const r = db[table].find((x) => x.id === id); if (!r) return;
    Object.assign(r, change, "updated_at" in r ? { updated_at: new Date().toISOString() } : {});
    outbox.push({ m: "PATCH", t: table, id, b: change });
    keep(true); emit(); sync();
  }
  function del(table, id) {
    const r = db[table].find((x) => x.id === id);
    db[table] = db[table].filter((x) => x.id !== id);
    outbox.push({ m: "DELETE", t: table, id });
    keep(true); emit(); sync(); return r;
  }
  async function flush() {
    while (outbox.length) {
      const o = outbox[0];
      const r = o.m === "POST" ? await api("POST", `/rest/v1/${o.t}?on_conflict=id`, o.b, "resolution=merge-duplicates,return=minimal")
        : await api(o.m, `/rest/v1/${o.t}?id=eq.${o.id}`, o.b, "return=minimal");
      if (!session) return false;
      if (!r.ok) {
        // No network, signed out, or the server is busy: keep it for later.
        if (r.status === 0 || r.status === 401 || r.status === 408 || r.status === 429 || r.status >= 500) return false;
        CM.failed = (CM.failed || 0) + 1;       // refused for good: do not block the rest
      }
      if (outbox[0] === o) outbox.shift();
      keep();
    }
    return true;
  }
  async function sync() {
    if (!session || session.dead) return;
    if (busy) { again = true; return; }
    busy = true;
    try {
      do {
        again = false;
        if (!(await flush())) { online = false; break; }
        const uid = session.uid;
        const names = Object.keys(TABLES);
        const got = await Promise.all(names.map((t) => api("GET", `/rest/v1/${t}?${TABLES[t]()}`)));
        const more = await Promise.all([
          api("GET", "/rest/v1/devices?select=id,name,platform,model,last_seen_at,agent_version&order=last_seen_at.desc.nullslast"),
          pages(`/rest/v1/usage_daily?select=device_id,day,app_key,app_label,seconds&day=gte.${ago(6)}&order=day.desc,device_id,app_key`),
          api("GET", "/rest/v1/app_rules?select=id,device_id,package_name,app_id,app_label,action,schedule,created_at"),
          api("GET", "/rest/v1/usage_limits?select=device_id,app_key,app_label,daily_minutes,created_at"),
          rpc("my_lock"),
          api("GET", `/rest/v1/usage_day_stats?select=${STATS}&day=gte.${ago(6)}`),
          api("GET", `/rest/v1/day_insights?select=device_id,day,data&day=gte.${ago(14)}`)]);
        if (!session || session.uid !== uid) return;
        // Something was typed while we were reading: send it first, then read again.
        if (outbox.length) { again = true; continue; }
        online = got.every((r) => r.ok) || got.some((r) => r.ok);
        names.forEach((t, i) => { if (got[i].ok && Array.isArray(got[i].data)) db[t] = got[i].data; });
        ["devices", "usage", "rules", "limits"].forEach((k, i) => { if (more[i].ok && Array.isArray(more[i].data)) extra[k] = more[i].data; });
        if (more[4].ok) extra.partner = more[4].data;
        if (more[5].ok && Array.isArray(more[5].data)) extra.stats = more[5].data;
        if (more[6].ok && Array.isArray(more[6].data)) extra.habits = more[6].data;
        extra.at = Date.now(); keep(); emit();
      } while (again);
    } finally { busy = false; }
    emit();
  }

  const CM = window.CM = {
    native, on, api, rpc, signIn, signOut, sync, add, patch, del, uuid, iso, today, ago, lsGet, lsSet,
    hasNative: !!port, changed,
    reply(id, value) { const f = waiting.get(id); if (f) { waiting.delete(id); f(value); } },
    event(name, value) { (listeners[name] || []).forEach((f) => f(value)); },
    recover: (email) => auth("recover?redirect_to=" + encodeURIComponent("https://controlme-dashboard.vercel.app/"), { email }),
    t: (name) => db[name] || [], get x() { return extra; }, get session() { return session; },
    get online() { return online; }, history, get old() { return old; }, get pending() { return outbox.length; },
    async start(info) {
      cfg = { url: info.url, anon: info.anon };
      let s = null; try { s = info.session ? JSON.parse(info.session) : null; } catch { /* old format */ }
      if (!port) s = lsGet("mh:session");
      // The app before 3.0 stored {access, refresh, email}: use it once.
      if (s && s.refresh && !s.uid) { session = { ...s, exp: 0 }; const ok = await refresh(); if (!ok) { session = null; } s = session; if (s) saveSession(s); }
      session = s && s.uid && s.refresh ? s : null;
      load();
    },
  };
  // Windows answers through messages, Android calls CM.reply / CM.event.
  if (window.chrome && window.chrome.webview) window.chrome.webview.addEventListener("message", (e) => {
    const m = typeof e.data === "string" ? JSON.parse(e.data) : e.data;
    if (m.event) CM.event(m.event, m.data); else CM.reply(m.id, m.data);
  });
})();
