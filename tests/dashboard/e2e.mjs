// End-to-end test of dashboard/index.html in real Chromium, with the
// Supabase backend mocked in-page (no real account or device touched).
// Run: node tests/dashboard/e2e.mjs   (screenshots -> tests/dashboard/shots/)
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../dashboard");
const SHOTS = path.resolve(path.dirname(new URL(import.meta.url).pathname), "shots");
fs.mkdirSync(SHOTS, { recursive: true });
const TYPES = { ".html": "text/html; charset=utf-8", ".png": "image/png", ".js": "text/javascript", ".webmanifest": "application/manifest+json", ".json": "application/json" };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
  if (p.endsWith("/")) p += "index.html";
  let f = path.join(ROOT, p);
  if (!f.startsWith(ROOT) || !fs.existsSync(f)) { f = path.join(ROOT, p, "index.html"); if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); } }
  res.writeHead(200, { "Content-Type": TYPES[path.extname(f)] || "application/octet-stream" });
  fs.createReadStream(f).pipe(res);
});
await new Promise((r) => server.listen(0, r));
const URL0 = `http://127.0.0.1:${server.address().port}/`;

// ---------------- mock backend state ----------------
const NOW = Date.now(), iso = (ms) => new Date(ms).toISOString();
const dayAgo = (n) => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - n); const p = (x) => String(x).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
const today = dayAgo(0);
// 20 past days of history for d1, so the 7/30-day views, movers and trends have something to show
const HISTORY = Array.from({ length: 20 }, (_, i) => i + 1).flatMap((n) => [
  { device_id: "d1", day: dayAgo(n), app_key: "com.instagram.android", app_label: "Instagram", seconds: 1200 + n * 60, updated_at: iso(NOW - n * 864e5) },
  { device_id: "d1", day: dayAgo(n), app_key: "com.google.android.youtube", app_label: "YouTube", seconds: n % 3 ? 1800 : 0, updated_at: iso(NOW - n * 864e5) },
  { device_id: "d1", day: dayAgo(n), app_key: "com.whatsapp", app_label: "WhatsApp", seconds: 600, updated_at: iso(NOW - n * 864e5) },
]).filter((r) => r.seconds);
const XSS = `');window.__pwned=1;//<img src=x onerror="window.__pwned=1">`;
// A tiny but valid 1x1 JPEG, so the live-screen <img> has real layout to click.
const JPEG = "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAAv/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAT8AH//Z";
function freshState() {
  return {
    users: { "a@x.com": "secret1" },
    devices: [
      { id: "d1", name: "موبايل الشغل", platform: "android", model: "Pixel 8", owner_id: "u1", last_seen_at: iso(NOW - 30000), agent_version: "android-0.4.2", created_at: iso(NOW - 9e6) },
      { id: "d2", name: "لابتوب <b>البيت</b>", platform: "windows", owner_id: "u1", last_seen_at: iso(NOW - 3600e3), agent_version: "windows-0.3.3", created_at: iso(NOW - 8e6) },
    ],
    deviceLinks: [], ctrlInvites: [],
    commands: [{ id: "c-old", device_id: "d1", type: "LOCK_DEVICE", status: "failed", error: "ENFORCEMENT_UNAVAILABLE", created_at: iso(NOW - 6e5), expires_at: iso(NOW + 1e6), payload: {} }],
    rules: [], limits: [{ id: "l1", device_id: "d1", app_key: "com.instagram.android", app_label: "Instagram", daily_minutes: 30 }],
    usage: [
      { device_id: "d1", day: today, app_key: "com.instagram.android", app_label: "Instagram", seconds: 2400, updated_at: iso(NOW - 6e4) },
      { device_id: "d1", day: today, app_key: "com.google.android.gm", app_label: "Gmail", seconds: 900, updated_at: iso(NOW - 6e4) },
      { device_id: "d2", day: today, app_key: "chrome.exe", app_label: "Chrome", seconds: 5400, updated_at: iso(NOW - 6e4) },
      ...HISTORY,
    ],
    stats: [{ device_id: "d1", day: today, unlocks: 41, screen_ons: 60, first_use: iso(NOW - 3e7), last_use: iso(NOW - 6e4), hourly: Array.from({ length: 24 }, (_, i) => (i > 8 && i < 23 ? 300 + i * 20 : 0)), opens: { "com.instagram.android": 17 }, blocked: { "com.zhiliaoapp.musically": 6 }, updated_at: iso(NOW - 6e4) }],
    apps: [
      { packageName: "com.instagram.android", label: "Instagram" }, { packageName: "com.zhiliaoapp.musically", label: "TikTok" },
      { packageName: "com.google.android.gm", label: "Gmail" }, { packageName: "com.evil", label: XSS }, { packageName: "com.whatsapp", label: "WhatsApp" },
    ],
    activity: [{ id: "a1", action: "command.success", device_id: "d1", details: { type: "PING" }, created_at: iso(NOW - 1e5) }, { id: "a2", action: "device_paired", device_id: "d2", details: {}, created_at: iso(NOW - 2e5) }],
    tasks: [], exercises: [], exLogs: [], notes: [], sleeps: [], plans: [], fit: {},
    screen: { sharing: false, remote_input: false, jpeg: null },
    posted: [], refreshFails: false, n: 0,
  };
}
let S = freshState();

function handle(method, url, body, auth) {
  const u = new URL(url), p = u.pathname, q = u.searchParams;
  const tokenOk = auth === "Bearer access-1";
  if (p === "/auth/v1/health") return [200, {}];
  if (p === "/auth/v1/token") {
    if (q.get("grant_type") === "password") return S.users[body.email] === body.password ? [200, { access_token: "access-1", refresh_token: "r1", user: { id: "u1", email: body.email } }] : [400, { error_description: "Invalid login credentials" }];
    return S.refreshFails ? [400, { error: "invalid refresh" }] : [200, { access_token: "access-1", refresh_token: "r1", user: { id: "u1", email: "a@x.com" } }];
  }
  if (p === "/auth/v1/signup") return body.email === "a@x.com" ? [422, { msg: "User already registered" }] : [200, { id: "u9", email: body.email }];
  if (p === "/auth/v1/recover" || p === "/auth/v1/logout") return [200, {}];
  if (!tokenOk) return [401, { message: "JWT expired" }];
  const eqv = (k) => (q.get(k) || "").replace(/^eq\./, "");
  if (p === "/rest/v1/devices") {
    if (method === "DELETE") { S.devices = S.devices.filter((d) => d.id !== eqv("id")); return [204, null]; }
    if (method === "POST") { const d = { id: "d" + ++S.n + "m", ...body, created_at: iso(Date.now()) }; S.devices.push(d); return [201, [d]]; }
    return [200, S.devices];
  }
  if (p === "/rest/v1/commands") {
    let rows = S.commands;
    if (q.get("id")) rows = rows.filter((c) => c.id === eqv("id"));
    if (q.get("device_id")) rows = rows.filter((c) => c.device_id === eqv("device_id"));
    if (q.get("status")) rows = rows.filter((c) => c.status === eqv("status"));
    return [200, [...rows].reverse()];
  }
  if (p === "/rest/v1/app_rules") {
    if (method === "POST") { const list = Array.isArray(body) ? body : [body]; list.forEach((r) => S.rules.push({ id: "r" + ++S.n, created_at: iso(Date.now()), schedule: null, mode: null, ...r })); S.posted.push(["rule", list]); return [201, list]; }
    if (method === "DELETE") { const before = S.rules.length; S.rules = S.rules.filter((r) => !((q.get("id") ? r.id === eqv("id") : true) && (q.get("mode") ? r.mode === eqv("mode") : true) && r.device_id === (eqv("device_id") || r.device_id))); return [before === S.rules.length ? 200 : 204, null]; }
    return [200, S.rules.filter((r) => r.device_id === eqv("device_id"))];
  }
  if (p === "/rest/v1/usage_daily") return [200, S.usage.filter((r) => (!q.get("device_id") || r.device_id === eqv("device_id")) && (!q.get("day") || (q.get("day").startsWith("gte.") ? r.day >= q.get("day").slice(4) : r.day === eqv("day"))))];
  if (p === "/rest/v1/usage_day_stats") return [200, S.stats.filter((r) => !q.get("device_id") || r.device_id === eqv("device_id"))];
  if (p === "/rest/v1/usage_limits") {
    if (method === "POST") { S.limits = S.limits.filter((l) => !(l.device_id === body.device_id && l.app_key === body.app_key)); S.limits.push({ id: "l" + ++S.n, ...body }); S.posted.push(["limit", body]); return [201, null]; }
    if (method === "DELETE") { S.limits = S.limits.filter((l) => l.id !== eqv("id")); return [204, null]; }
    return [200, S.limits.filter((l) => l.device_id === eqv("device_id"))];
  }
  if (p === "/rest/v1/tasks") {
    if (method === "POST") { const t = { id: "tk" + ++S.n, done: false, done_at: null, note: null, created_at: iso(Date.now()), ...body }; S.tasks.push(t); S.posted.push(["task", body]); return [201, [t]]; }
    if (method === "PATCH") { const t = S.tasks.find((x) => x.id === eqv("id")); if (t) Object.assign(t, body); return [200, t ? [t] : []]; }
    if (method === "DELETE") { S.tasks = S.tasks.filter((x) => x.id !== eqv("id")); return [204, null]; }
    return [200, [...S.tasks].sort((a, b) => (a.done - b.done) || ((a.sort || 0) - (b.sort || 0)))];
  }
  if (p === "/rest/v1/exercises") {
    if (method === "POST") { const x = { id: "ex" + ++S.n, emoji: null, created_at: iso(Date.now()), ...body }; S.exercises.push(x); S.posted.push(["exercise", body]); return [201, [x]]; }
    if (method === "PATCH") { const x = S.exercises.find((e) => e.id === eqv("id")); if (x) Object.assign(x, body); return [200, x ? [x] : []]; }
    if (method === "DELETE") { S.exercises = S.exercises.filter((e) => e.id !== eqv("id")); return [204, null]; }
    return [200, [...S.exercises].sort((a, b) => (a.sort || 0) - (b.sort || 0))];
  }
  if (p === "/rest/v1/exercise_logs") {
    if (method === "POST") { let l = S.exLogs.find((x) => x.exercise_id === body.exercise_id && x.period_key === body.period_key); if (l) l.count = body.count; else S.exLogs.push({ id: "xl" + ++S.n, ...body }); return [201, null]; }
    let rows = S.exLogs; const pk = q.get("period_key");
    if (pk && pk.startsWith("in.")) { const keys = pk.slice(3).replace(/^\(|\)$/g, "").split(",").map((k) => decodeURIComponent(k)); rows = rows.filter((x) => keys.includes(x.period_key)); }
    return [200, rows];
  }
  if (p === "/rest/v1/notes") {
    if (method === "POST") { const n = { id: "nt" + ++S.n, title: "", body: "", pinned: false, created_at: iso(Date.now()), updated_at: iso(Date.now()), ...body }; S.notes.unshift(n); S.posted.push(["note", body]); return [201, [n]]; }
    if (method === "PATCH") { const n = S.notes.find((x) => x.id === eqv("id")); if (n) Object.assign(n, body, { updated_at: iso(Date.now()) }); return [200, n ? [n] : []]; }
    if (method === "DELETE") { S.notes = S.notes.filter((x) => x.id !== eqv("id")); return [204, null]; }
    return [200, [...S.notes].sort((a, b) => (b.pinned - a.pinned) || (b.updated_at > a.updated_at ? 1 : -1))];
  }
  if (p === "/rest/v1/sleep_logs") {
    if (method === "POST") { S.sleeps = S.sleeps.filter((x) => x.day !== body.day); const s = { id: "sl" + ++S.n, created_at: iso(Date.now()), updated_at: iso(Date.now()), ...body }; S.sleeps.push(s); S.posted.push(["sleep", body]); return [201, [s]]; }
    if (method === "DELETE") { S.sleeps = S.sleeps.filter((x) => x.id !== eqv("id")); return [204, null]; }
    return [200, [...S.sleeps].sort((a, b) => (b.day > a.day ? 1 : -1))];
  }
  if (p === "/rest/v1/plan_blocks") {
    if (method === "POST") { const b = { id: "pb" + ++S.n, done: false, created_at: iso(Date.now()), updated_at: iso(Date.now()), ...body }; S.plans.push(b); S.posted.push(["plan", body]); return [201, [b]]; }
    if (method === "PATCH") { const b = S.plans.find((x) => x.id === eqv("id")); if (b) Object.assign(b, body); return [200, b ? [b] : []]; }
    if (method === "DELETE") { S.plans = S.plans.filter((x) => x.id !== eqv("id")); return [204, null]; }
    return [200, [...S.plans].filter((x) => !q.get("day") || x.day === eqv("day")).sort((a, b) => (a.start_at > b.start_at ? 1 : -1))];
  }
  // Fitness & Nutrition: generic owner-scoped CRUD over the fit_* tables.
  if (p.startsWith("/rest/v1/fit_")) {
    const table = p.slice("/rest/v1/".length);
    S.fit[table] ??= [];
    const rows = S.fit[table];
    if (method === "POST") {
      const list = Array.isArray(body) ? body : [body];
      const oc = q.get("on_conflict");
      const out = list.map((bd) => {
        if (oc) { const keys = oc.split(","); const ex = rows.find((r) => keys.every((k) => r[k] === bd[k])); if (ex) { Object.assign(ex, bd); return ex; } }
        const row = { id: table + "_" + ++S.n, created_at: iso(Date.now()), ...bd }; rows.push(row); return row;
      });
      S.posted.push(["fit", table, list]);
      return [201, out];
    }
    if (method === "PATCH") { const row = rows.find((r) => r.id === eqv("id")); if (row) Object.assign(row, body); return [200, row ? [row] : []]; }
    if (method === "DELETE") { S.fit[table] = rows.filter((r) => r.id !== eqv("id")); return [204, null]; }
    const res = rows.filter((r) => {
      for (const [k, v] of q) {
        if (["select", "order", "limit", "offset", "on_conflict"].includes(k)) continue;
        if (v.startsWith("eq.")) { if (String(r[k] ?? "") !== v.slice(3)) return false; }
        else if (v.startsWith("gte.")) { if (!(String(r[k] ?? "") >= v.slice(4))) return false; }
        else if (v.startsWith("lte.")) { if (!(String(r[k] ?? "") <= v.slice(4))) return false; }
      }
      return true;
    });
    return [200, res];
  }
  if (p.startsWith("/storage/v1/object/sign/")) return [200, { signedURL: "/dummy" }];
  if (p.startsWith("/storage/v1/object/")) return [200, { Key: "ok" }];
  if (p === "/rest/v1/activity_logs") return [200, S.activity.filter((a) => !q.get("device_id") || a.device_id === eqv("device_id"))];
  if (p === "/rest/v1/device_links") {
    if (method === "DELETE") { S.deviceLinks = S.deviceLinks.filter((l) => l.id !== eqv("id")); return [204, null]; }
    let rows = S.deviceLinks;
    if (q.get("device_id")) rows = rows.filter((l) => l.device_id === eqv("device_id"));
    if (q.get("user_id")) rows = rows.filter((l) => l.user_id === eqv("user_id"));
    if (q.get("role")) rows = rows.filter((l) => l.role === eqv("role"));
    return [200, rows];
  }
  if (p === "/rest/v1/rpc/create_controller_invite") {
    const code = "246801";
    S.ctrlInvites.push({ code, device_id: body.p_device_id, permissions: body.p_permissions || [], label: body.p_label || null });
    S.posted.push(["ctrl-invite", body.p_permissions]);
    return [200, [{ code, expires_at: iso(Date.now() + 9e5) }]];
  }
  if (p === "/rest/v1/rpc/redeem_controller_invite") {
    const inv = S.ctrlInvites.find((i) => i.code === body.p_code);
    if (!inv) return [400, { message: "code invalid or expired" }];
    S.deviceLinks.push({ id: "dl" + ++S.n, device_id: inv.device_id, user_id: "u1", role: "controller", status: "approved", permissions: inv.permissions, label: inv.label });
    const dev = S.devices.find((d) => d.id === inv.device_id) || { id: inv.device_id, name: "جهاز مشترك" };
    return [200, [{ out_device_id: dev.id, out_device_name: dev.name, out_permissions: inv.permissions }]];
  }
  const fn = p.replace("/functions/v1/command-engine", "");
  if (fn === "/commands" && method === "POST") {
    const c = { id: "c" + ++S.n, device_id: body.device_id, type: body.type, payload: body.payload, status: "pending", created_at: iso(Date.now()), expires_at: iso(Date.now() + 3e5) };
    if (body.type === "START_SCREEN_SHARE") return [409, { error: "No active consented screen-share session for this device" }];
    S.commands.push(c); S.posted.push(["cmd", body.type, body.payload]);
    if (body.type === "GET_INSTALLED_APPS") setTimeout(() => { c.status = "success"; c.result = { apps: S.apps }; }, 1500);
    return [201, { command: c }];
  }
  let m;
  if ((m = fn.match(/^\/commands\/(.+)\/cancel$/))) { const c = S.commands.find((x) => x.id === m[1]); if (c?.status !== "pending") return [409, {}]; c.status = "expired"; c.error = "CANCELLED_BY_CONTROLLER"; return [200, { command: c }]; }
  if (fn === "/device/screen-frame") {
    const ua = iso(NOW);
    S.frameReads = (S.frameReads || 0) + 1;
    // T3: honour conditional polling — a matching `since` skips the big base64.
    if (q.get("since") === ua) { S.frameUnchangedReads = (S.frameUnchangedReads || 0) + 1; return [200, { sharing: S.screen.sharing, remote_input: S.screen.remote_input, unchanged: true, updated_at: ua }]; }
    return [200, { sharing: S.screen.sharing, remote_input: S.screen.remote_input, jpeg_base64: S.screen.jpeg, updated_at: ua }];
  }
  if (fn === "/device/tokens" && method === "GET") return [200, { tokens: [{ id: "t1", created_at: iso(NOW - 1e6), last_used_at: iso(NOW - 6e4), revoked_at: null }] }];
  if (fn === "/pair/claim") return body.code === "123456" ? [200, { status: "claimed" }] : body.code === "111111" ? [404, { error: "Code expired", reason: "expired" }] : [404, { error: "Code not found", reason: "unknown-code" }];
  return [404, { error: "unmocked " + method + " " + p }];
}

const browser = await chromium.launch();
const results = [];
async function scenario(name, fn, opts = {}) {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1360, height: 900 }, deviceScaleFactor: 1, locale: "ar-EG", colorScheme: opts.scheme || "dark", ...(opts.ctx || {}) });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/fonts\.g|Failed to load resource/.test(m.text())) errors.push("console: " + m.text()); });
  await page.route("**/*.supabase.co/**", async (route) => {
    const r = route.request();
    let body = null; try { body = r.postDataJSON(); } catch {}
    const [status, data] = handle(r.method(), r.url(), body || {}, r.headers()["authorization"]);
    await route.fulfill({ status, contentType: "application/json", body: data == null ? "" : JSON.stringify(data) });
  });
  try {
    await fn(page, ctx);
    assert.deepEqual(errors, [], "no JS errors");
    results.push(["PASS", name]);
  } catch (e) {
    results.push(["FAIL", name, e.message.split("\n").slice(0, 4).join(" | ")]);
    await page.screenshot({ path: path.join(SHOTS, "FAIL-" + name.replace(/\W+/g, "_") + ".png") }).catch(() => {});
  }
  await ctx.close();
}
async function login(page) {
  await page.goto(URL0);
  await page.fill("#email", "a@x.com"); await page.fill("#password", "secret1");
  await page.click("#authBtn");
  await page.waitForSelector("#appView:not(.hidden)");
}
const toastHas = (page, re) => page.waitForFunction((src) => [...document.querySelectorAll(".toast")].some((t) => new RegExp(src).test(t.textContent)), re.source, { timeout: 5000 });

await scenario("auth: validation, wrong password, signup, forgot password", async (page) => {
  await page.goto(URL0);
  await page.screenshot({ path: path.join(SHOTS, "01-login-desktop.png") });
  await page.click("#authBtn");
  assert.match(await page.textContent("#authMsg"), /بريد إلكتروني صحيح/);
  await page.fill("#email", "a@x.com"); await page.fill("#password", "123");
  await page.click("#authBtn"); assert.match(await page.textContent("#authMsg"), /٦ حروف/);
  await page.fill("#password", "wrongpass"); await page.press("#password", "Enter");
  await page.waitForFunction(() => /غلط/.test(document.querySelector("#authMsg").textContent));
  await page.click("#pwToggle"); assert.equal(await page.getAttribute("#password", "type"), "text");
  await page.click("#tabSignup"); await page.fill("#password", "secret1"); await page.click("#authBtn");
  await page.waitForFunction(() => /عنده حساب/.test(document.querySelector("#authMsg").textContent));
  await page.fill("#email", "new@x.com"); await page.click("#authBtn");
  await page.waitForFunction(() => /تم إنشاء الحساب/.test(document.querySelector("#authMsg").textContent));
  await page.click("#forgotBtn");
  await page.waitForFunction(() => /رابط/.test(document.querySelector("#authMsg").textContent));
});

await scenario("home: KPIs, top apps, devices, no XSS from device names", async (page) => {
  await login(page);
  await page.waitForFunction(() => document.querySelectorAll("#kpis .kpi").length === 4 && /Chrome/.test(document.querySelector("#homeTop").textContent));
  const k = await page.textContent("#kpis");
  assert.match(k, /١/); // 1 device online
  assert.match(await page.textContent("#homeDevices"), /لابتوب <b>البيت<\/b>/); // shown as text, not markup
  assert.equal(await page.locator("#homeDevices b:has-text('البيت')").count(), 0);
  await page.screenshot({ path: path.join(SHOTS, "02-home-desktop.png") });
});

await scenario("device page: commands, cancel, failed hint; no screen/remote surveillance in the UI", async (page) => {
  await login(page);
  await page.click("[data-nav=devices]");
  await page.click(".device-card >> nth=0");
  await page.waitForSelector("#devicePage:not(.hidden)");
  await page.click("[data-action=send][data-type=PING]");
  await toastHas(page, /اتبعت «اختبار الاتصال»/);
  await page.click("[data-dtab=commands]");
  await page.waitForSelector("[data-action=cancel-cmd]");
  assert.match(await page.textContent("#cmdList"), /مسؤول الجهاز/); // friendly hint for ENFORCEMENT_UNAVAILABLE
  await page.click("[data-action=cancel-cmd]");
  await toastHas(page, /اتلغى الأمر/);
  await page.click("[data-dtab=overview]");
  // Surveillance is gone from the UI entirely: no screen-share / screenshot /
  // remote-control buttons, and no live-screen card or panel.
  const surveil = await page.evaluate(() => ({
    share: !!document.querySelector("[data-type=START_SCREEN_SHARE]"),
    shot: !!document.querySelector("[data-type=TAKE_SCREENSHOT]"),
    screenCard: !!document.getElementById("screenCard"),
    screenImg: !!document.getElementById("screenImg"),
    screenCtl: !!document.getElementById("screenCtl"),
  }));
  assert.ok(!surveil.share && !surveil.shot, "no screen-share / screenshot quick buttons");
  assert.ok(!surveil.screenCard && !surveil.screenImg && !surveil.screenCtl, "no live-screen card / image / control panel");
  await page.screenshot({ path: path.join(SHOTS, "03-device-overview.png"), fullPage: true });
});

await scenario("apps: fetch list, malicious app label is inert, temp lock", async (page) => {
  await login(page);
  await page.evaluate(() => openDevice("d1"));
  await page.click("[data-dtab=apps]");
  await page.click("#appsRefreshBtn");
  await page.waitForFunction(() => document.querySelectorAll("#appsList .app").length === 5, null, { timeout: 12000 });
  await page.click(`.app:has-text("window.__pwned") [data-action=temp-lock]`);
  await page.click("[data-tl='60']");
  await page.click("#tlGo");
  await toastHas(page, /إيقاف مؤقت/);
  assert.equal(await page.evaluate(() => window.__pwned), undefined, "XSS executed!");
  const last = S.posted.at(-1);
  assert.equal(last[1], "TEMP_LOCK"); assert.equal(last[2].duration_seconds, 3600); assert.equal(last[2].package_name, "com.evil");
  await page.fill("#appsSearch", "gma");
  assert.equal(await page.locator("#appsList .app").count(), 1);
  await page.screenshot({ path: path.join(SHOTS, "04-apps.png"), fullPage: true });
});

await scenario("focus: session suggests distracting apps, sends TEMP_LOCK, shows countdown", async (page) => {
  await login(page);
  await page.evaluate(() => { localStorage.setItem("cm_apps_d1", JSON.stringify({ apps: [{ id: "com.instagram.android", label: "Instagram" }, { id: "com.zhiliaoapp.musically", label: "TikTok" }, { id: "com.google.android.gm", label: "Gmail" }], at: Date.now() })); });
  await page.evaluate(() => openDevice("d1"));
  await page.click("[data-dtab=focus]");
  const checked = await page.$$eval("#focusApps input:checked", (els) => els.map((e) => e.value));
  assert.deepEqual(checked.sort(), ["com.instagram.android", "com.zhiliaoapp.musically"]);
  await page.click("#focusDur [data-min='50']");
  S.posted = [];
  await page.click("#focusStart");
  await page.waitForSelector(".focus-live");
  assert.equal(S.posted.filter((x) => x[1] === "TEMP_LOCK" && x[2].duration_seconds === 3000).length, 2);
  assert.match(await page.textContent("#focusTimer"), /^(49|50):\d\d$/);
  await page.screenshot({ path: path.join(SHOTS, "05-focus-live.png") });
  await page.click("[data-action=focus-stop]"); await page.click("#mOk");
  await page.waitForFunction(() => !document.querySelector(".focus-live"));
  assert.equal(S.posted.filter((x) => x[1] === "UNLOCK_APP").length, 2);
});

await scenario("modes + rules: selections survive the 5s refresh; mode on/off; scheduled rule", async (page) => {
  await login(page);
  await page.evaluate(() => { localStorage.setItem("cm_apps_d1", JSON.stringify({ apps: [{ id: "com.instagram.android", label: "Instagram" }, { id: "com.google.android.gm", label: "Gmail" }], at: Date.now() })); });
  await page.evaluate(() => openDevice("d1"));
  await page.click("[data-dtab=focus]");
  await page.check(`#modesBox input[data-mode=deepwork][value="com.instagram.android"]`);
  await page.fill("#md_s_deepwork", "10:00");
  await page.selectOption("#ruleAppSel", "com.google.android.gm");
  await page.waitForTimeout(6500); // one polling cycle
  assert.equal(await page.isChecked(`#modesBox input[data-mode=deepwork][value="com.instagram.android"]`), true, "mode checkbox wiped by refresh");
  assert.equal(await page.inputValue("#md_s_deepwork"), "10:00", "time wiped by refresh");
  assert.equal(await page.inputValue("#ruleAppSel"), "com.google.android.gm", "rule select reset by refresh");
  await page.click("[data-action=mode-on][data-mode=deepwork]");
  await page.waitForSelector(".mode.on");
  const rule = S.rules.find((r) => r.mode === "deepwork");
  assert.equal(rule.schedule.start, "10:00"); assert.equal(rule.package_name, "com.instagram.android");
  await page.selectOption("#ruleKind", "schedule");
  await page.click("#ruleAddBtn");
  await page.waitForFunction(() => /Gmail/.test(document.querySelector("#rulesList").textContent));
  await page.screenshot({ path: path.join(SHOTS, "06-focus-tab.png"), fullPage: true });
  await page.click("[data-action=mode-off][data-mode=deepwork]");
  await page.waitForFunction(() => !document.querySelector(".mode.on"));
});

await scenario("usage: KPIs, charts, insights, ranges, limit alert, CSV, add limit", async (page) => {
  await login(page);
  await page.evaluate(() => openDevice("d1"));
  await page.click("[data-dtab=usage]");
  await page.waitForFunction(() => document.querySelectorAll("#usageStats .kpi").length === 8 && document.querySelectorAll("#usageWeek .vchart .b").length === 7);
  assert.match(await page.textContent("#usageAlerts"), /Instagram/); // 40 min > 30 min limit
  assert.equal(await page.locator("#usageHourly .vchart .b").count(), 24);
  assert.ok(await page.locator("#usageInsights li").count() >= 2, "insights shown");
  assert.match(await page.textContent("#usageStats"), /فتح القفل/);
  assert.match(await page.textContent("#usageBlocked"), /TikTok/); // label, not package name
  assert.match(await page.textContent("#usageCats"), /سوشيال ميديا/);
  assert.match(await page.textContent("#usageTop"), /Instagram/);
  // yesterday: no hourly details for it in the mock, so the chart is empty with a note
  await page.click("#usageRange [data-range=y]");
  await page.waitForFunction(() => /التفاصيل لسه/.test(document.querySelector("#usageDetailNote").textContent));
  assert.match(await page.textContent("#usageTop"), /YouTube|Instagram/);
  // 30 days: dense trend, weekday card, movers vs previous month
  await page.click("#usageRange [data-range='30']");
  await page.waitForFunction(() => document.querySelectorAll("#usageWeek .vchart.dense .b").length === 30);
  assert.ok(await page.isVisible("#usageWeekdayCard"));
  assert.equal(await page.locator("#usageWeekday .b").count(), 7);
  assert.equal(await page.locator("#usageStats .kpi").count(), 8);
  // CSV export of the shown range
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#usageExport")]);
  const csv = fs.readFileSync(await dl.path(), "utf8");
  assert.match(csv, /Instagram/); assert.match(csv, /سوشيال ميديا/);
  await page.click("#usageRange [data-range='7']");
  await page.waitForFunction(() => document.querySelectorAll("#usageWeek .vchart .b").length === 7);
  assert.ok(await page.isHidden("#usageWeekdayCard"));
  await page.selectOption("#limitAppSel", "com.google.android.gm"); await page.fill("#limitMinutes", "45");
  await page.click("#limitAddBtn");
  await toastHas(page, /اتحفظ الحد/);
  assert.equal(S.posted.at(-1)[1].daily_minutes, 45);
  await page.click("#usageRange [data-range='30']");
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOTS, "07b-usage-30days.png"), fullPage: true });
  await page.click("#usageRange [data-range='1']");
  await page.screenshot({ path: path.join(SHOTS, "07-usage.png"), fullPage: true });
});

await scenario("usage hub: all devices combined + per-device scope", async (page) => {
  await login(page);
  await page.click("[data-nav=usage]");
  await page.waitForSelector("#page-usage:not(.hidden)");
  // scope chips: الكل + the two devices
  await page.waitForFunction(() => document.querySelectorAll("#uhScope [data-uhscope]").length === 3);
  await page.waitForFunction(() => document.querySelectorAll("#uhStats .kpi").length === 4);
  // per-device breakdown names both devices (combined view)
  await page.waitForFunction(() => { const t = document.querySelector("#uhPerDevice").textContent; return /موبايل الشغل/.test(t) && /لابتوب/.test(t); });
  // combined week chart note
  assert.match(await page.textContent("#uhWeekNote"), /كل الأجهزة/);
  await page.screenshot({ path: path.join(SHOTS, "08-usage-hub-all.png"), fullPage: true });
  // switch to the laptop only
  await page.click("#uhScope [data-uhscope]:nth-child(3)");
  await page.waitForFunction(() => /لابتوب/.test(document.querySelector("#uhWeekNote").textContent));
  // malicious device name stays inert (no <b> execution / pwned)
  assert.equal(await page.evaluate(() => window.__pwned), undefined);
  await page.screenshot({ path: path.join(SHOTS, "08-usage-hub-laptop.png"), fullPage: true });
});

await scenario("tasks: add, priority reorder, done, delete, XSS-safe", async (page) => {
  await login(page);
  await page.click("[data-nav=productivity]");
  await page.waitForSelector("#page-productivity:not(.hidden)");
  await page.waitForSelector("#prodTasks:not(.hidden)"); // tasks is the default tab
  // add two tasks
  await page.fill("#taskInput", "اقرأ كتاب"); await page.click("#taskAddBtn");
  await page.waitForFunction(() => document.querySelectorAll("#taskList .trow").length === 1);
  await page.fill("#taskInput", "مذاكرة"); await page.press("#taskInput", "Enter");
  await page.waitForFunction(() => document.querySelectorAll("#taskList .trow").length === 2);
  // empty state hidden once there are tasks
  assert.ok(await page.isHidden("#taskEmpty"));
  // first task is "اقرأ كتاب" (#1)
  assert.match(await page.textContent("#taskList .trow:nth-child(1) .ttitle"), /اقرأ كتاب/);
  // move the 2nd task up -> it becomes #1
  await page.click("#taskList .trow:nth-child(2) [data-taskup]");
  await page.waitForFunction(() => /مذاكرة/.test(document.querySelector("#taskList .trow:nth-child(1) .ttitle").textContent));
  // mark the (now) first task done -> it leaves the open list, a separator shows
  await page.click("#taskList .trow:nth-child(1) [data-taskdone]");
  await page.waitForSelector("#taskList .tsep");
  await page.waitForSelector("#taskList .trow.is-done");
  await page.screenshot({ path: path.join(SHOTS, "13-tasks.png"), fullPage: true });
  // XSS: a malicious task title stays inert
  await page.fill("#taskInput", XSS); await page.click("#taskAddBtn");
  await page.waitForFunction((n) => document.querySelectorAll("#taskList .trow").length === n, 3);
  assert.equal(await page.evaluate(() => window.__pwned), undefined);
  // delete a task (confirm via themed modal)
  const before = await page.evaluate(() => document.querySelectorAll("#taskList .trow").length);
  await page.click("#taskList .trow:nth-child(1) [data-taskdel]");
  await page.click("#mOk");
  await page.waitForFunction((n) => document.querySelectorAll("#taskList .trow").length === n - 1, before);
});

await scenario("exercise: daily + monthly, log progress, reach target", async (page) => {
  await login(page);
  await page.click("[data-nav=productivity]");
  await page.waitForSelector("#page-productivity:not(.hidden)");
  await page.click("#prodTabs [data-prodtab=exercise]");
  await page.waitForSelector("#prodExercise:not(.hidden)");
  assert.ok(await page.isHidden("#prodTasks")); // switching tab hides the other panel
  // add a daily exercise, target 3
  await page.fill("#exName", "جري"); await page.fill("#exEmoji", "🏃");
  await page.selectOption("#exPeriod", "daily"); await page.fill("#exTarget", "3");
  await page.click("#exAddBtn");
  await page.waitForFunction(() => document.querySelectorAll("#exDaily .exrow").length === 1);
  assert.ok(await page.isHidden("#exEmpty"));
  // + twice -> 2/3, not done yet
  await page.click("#exDaily .exrow:nth-child(1) [data-explus]");
  await page.click("#exDaily .exrow:nth-child(1) [data-explus]");
  await page.waitForFunction(() => /٢ \/ ٣/.test(document.querySelector("#exDaily .excount").textContent));
  assert.equal(await page.$("#exDaily .exrow.is-done"), null);
  // + once more -> 3/3, done badge
  await page.click("#exDaily .exrow:nth-child(1) [data-explus]");
  await page.waitForSelector("#exDaily .exrow.is-done");
  // add a monthly exercise -> shows in the monthly card
  await page.fill("#exName", "قراءة ١٠ كتب"); await page.selectOption("#exPeriod", "monthly"); await page.fill("#exTarget", "10");
  await page.click("#exAddBtn");
  await page.waitForFunction(() => document.querySelectorAll("#exMonthly .exrow").length === 1);
  assert.match(await page.textContent("#exMonthly .exname"), /قراءة/);
  await page.screenshot({ path: path.join(SHOTS, "14-exercise.png"), fullPage: true });
});

await scenario("pairing modal: code filter, wrong code, keyboard Escape", async (page) => {
  await login(page);
  await page.click("[data-nav=devices]");
  await page.click("#pairBtn");
  await page.click("#pairStep2");
  await page.fill("#pairCode", "12ab34");
  assert.equal(await page.inputValue("#pairCode"), "1234");
  await page.fill("#pairCode", "999999"); await page.fill("#pairName", "تابلت");
  await page.click("#pairGo");
  await toastHas(page, /مش موجود/);
  await page.fill("#pairCode", "111111");
  await page.click("#pairGo");
  await toastHas(page, /انتهت صلاحيته/);
  await page.keyboard.press("Escape");
  await page.waitForSelector("#modalWrap:not(.open)", { state: "attached" });
});

await scenario("notifications: feed aggregates pairings + offline device, mark all read clears badge", async (page) => {
  await login(page);
  // badge counts unread events across devices (device_paired + offline d2 = 2)
  await page.waitForFunction(() => document.querySelector(".js-notifbadge")?.textContent === "2"
    && !document.querySelector(".js-notifbadge").classList.contains("hidden"));
  await page.click("[data-nav=notifications]");
  await page.waitForSelector("#page-notifications:not(.hidden)");
  await page.waitForFunction(() => document.querySelectorAll("#notifList .li").length >= 2);
  // the offline device and the new pairing both surface
  assert.match(await page.textContent("#notifList"), /غير متصل/);
  assert.match(await page.textContent("#notifList"), /جهاز جديد/);
  // unread items are marked
  assert.ok(await page.evaluate(() => document.querySelectorAll("#notifList .notif-unread").length >= 2));
  // mark all read hides the badge and clears the dots
  await page.click("#notifReadAll");
  await page.waitForFunction(() => [...document.querySelectorAll(".js-notifbadge")].every((b) => b.classList.contains("hidden")));
  await page.waitForFunction(() => document.querySelectorAll("#notifList .notif-dot").length === 0);
});

await scenario("activity, settings, theme, delete device, logout", async (page) => {
  await login(page);
  await page.click("[data-nav=activity]");
  await page.waitForFunction(() => /اتنفذ بنجاح/.test(document.querySelector("#activity").textContent));
  await page.click("[data-nav=settings]");
  await page.click("[data-theme-set=light]");
  assert.equal(await page.getAttribute("html", "data-theme"), "light");
  await page.click("#advDetails summary");
  await page.waitForFunction(() => /نشط/.test(document.querySelector("#advTokens").textContent));
  await page.screenshot({ path: path.join(SHOTS, "08-settings-light.png"), fullPage: true });
  await page.click("[data-nav=home]");
  await page.screenshot({ path: path.join(SHOTS, "09-home-light.png") });
  await page.evaluate(() => openDevice("d2"));
  await page.click("#delDevBtn"); await page.click("#mOk");
  await toastHas(page, /اتحذف/);
  assert.equal(S.devices.length, 1);
  await page.click("[data-nav=settings]"); await page.click("#logoutBtn"); await page.click("#mOk");
  await page.waitForSelector("#authView:not(.hidden)");
  assert.equal(await page.evaluate(() => localStorage.getItem("cm_session")), null);
});

await scenario("expired session falls back to login with a clear message", async (page) => {
  await login(page);
  S.refreshFails = true;
  await page.route("**/*.supabase.co/rest/**", (route) => route.fulfill({ status: 401, contentType: "application/json", body: "{}" }));
  await page.waitForSelector("#authView:not(.hidden)", { timeout: 9000 });
  assert.match(await page.textContent("#authMsg"), /انتهت الجلسة/);
  S.refreshFails = false;
});

await scenario("mobile layout: bottom nav, no horizontal overflow", async (page) => {
  await page.goto(URL0);
  await page.screenshot({ path: path.join(SHOTS, "10-login-mobile.png") });
  await login(page);
  await page.waitForFunction(() => /Chrome/.test(document.querySelector("#homeTop").textContent));
  assert.ok(await page.isVisible("#mobNav")); assert.ok(!(await page.isVisible(".sidebar")));
  // the bottom bar is trimmed to the 4 main pages + a «المزيد» button (not all 10)
  const navKeys = await page.$$eval("#mobNav [data-nav]", (b) => b.map((x) => x.dataset.nav));
  assert.deepEqual(navKeys, ["home", "devices", "usage", "productivity"], "only the four primary tabs sit in the bar");
  assert.ok(await page.isVisible("#moreBtn"), "«المزيد» button present");
  // the bottom nav is really tappable
  await page.tap("#mobNav [data-nav=devices]");
  await page.waitForSelector("#page-devices:not(.hidden)");
  // «المزيد» opens a sheet with the secondary pages, and tapping one navigates + closes it
  assert.ok(!(await page.isVisible("#moreSheet")), "sheet closed by default");
  await page.tap("#moreBtn");
  await page.waitForSelector("#moreSheet.open");
  const moreKeys = await page.$$eval("#moreSheetList [data-moreitem]", (b) => b.map((x) => x.dataset.moreitem));
  assert.deepEqual(moreKeys, ["fitness", "notes", "plan", "sleep", "activity", "notifications", "settings"], "the rest live in «المزيد»");
  await page.screenshot({ path: path.join(SHOTS, "22-more-sheet.png"), fullPage: true });
  await page.tap("#moreSheetList [data-moreitem=sleep]");
  await page.waitForSelector("#page-sleep:not(.hidden)");
  await page.waitForFunction(() => !document.querySelector("#moreSheet").classList.contains("open"));
  assert.ok(await page.$eval("#moreBtn", (e) => e.classList.contains("active")), "«المزيد» is lit while on a sheet page");
  const pages = ["home", "devices", "usage", "productivity", "fitness", "activity", "notifications", "settings"];
  for (const p of pages) {
    await page.evaluate((x) => showPage(x), p);
    const ov = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(ov <= 1, `${p} overflows by ${ov}px`);
  }
  await page.click("#mobNav [data-nav=home]");
  await page.screenshot({ path: path.join(SHOTS, "11-home-mobile.png"), fullPage: true });
  await page.evaluate(() => openDevice("d1"));
  for (const t of ["overview", "focus", "usage", "apps", "commands"]) {
    await page.click(`[data-dtab=${t}]`);
    const ov = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(ov <= 1, `device ${t} overflows by ${ov}px`);
  }
  await page.click("[data-dtab=usage]"); await page.waitForSelector("#usageStats .kpi");
  await page.screenshot({ path: path.join(SHOTS, "12-usage-mobile.png"), fullPage: true });
}, { viewport: { width: 390, height: 844 }, ctx: { isMobile: true, hasTouch: true } });

await scenario("notes + sleep: add a thought, voice button degrades gracefully, log a night, summary", async (page) => {
  await login(page);
  // --- Notes ---
  await page.click("[data-nav=notes]");
  await page.waitForSelector("#page-notes:not(.hidden)");
  await page.fill("#noteTitle", "خطة بكرة");
  await page.fill("#noteBody", "أخلّص التقرير وأتمشى نص ساعة");
  await page.click("#noteSaveBtn");
  await page.waitForFunction(() => /خطة بكرة/.test(document.querySelector("#noteList").textContent));
  assert.equal(await page.inputValue("#noteBody"), "", "composer clears after save");
  // Voice: force the no-support path and assert it degrades without crashing.
  await page.evaluate(() => { try { delete window.SpeechRecognition; } catch {} try { delete window.webkitSpeechRecognition; } catch {} Object.defineProperty(window, "SpeechRecognition", { value: undefined, configurable: true }); Object.defineProperty(window, "webkitSpeechRecognition", { value: undefined, configurable: true }); });
  await page.click("#noteMicBtn");
  await toastHas(page, /مش مدعوم|كروم/);
  await page.screenshot({ path: path.join(SHOTS, "16-notes.png"), fullPage: true });
  // pin round-trips
  await page.click("[data-action=note-pin]");
  await page.waitForFunction(() => /مثبّتة/.test(document.querySelector("#noteList").textContent));
  // --- Sleep ---
  await page.click("[data-nav=sleep]");
  await page.waitForSelector("#page-sleep:not(.hidden)");
  await page.fill("#sleepBed", "23:00");
  await page.fill("#sleepWake", "06:30");
  await page.waitForFunction(() => /س/.test(document.querySelector("#sleepCalc").textContent));
  await page.click("#sleepSaveBtn");
  await page.waitForFunction(() => !document.querySelector("#sleepListCard").classList.contains("hidden"));
  assert.match(await page.textContent("#sleepSummary"), /متوسط النوم/);
  await page.screenshot({ path: path.join(SHOTS, "17-sleep.png"), fullPage: true });
});

await scenario("trusted controller (owner): invite a person, see powers scoped, revoke", async (page) => {
  await login(page);
  await page.waitForFunction(() => /Chrome/.test(document.querySelector("#homeTop").textContent));
  await page.evaluate(() => openDevice("d1"));
  await page.waitForSelector("#devicePage:not(.hidden)");
  // owner sees the controllers card + the owner-only delete card
  assert.ok(!(await page.$eval("#controllersCard", (e) => e.classList.contains("hidden"))), "owner sees controllers card");
  assert.ok(!(await page.$eval("#deleteCard", (e) => e.classList.contains("hidden"))), "owner sees delete card");
  // open the invite modal, keep lock powers only (no screen), generate a code
  await page.click("#ctrlInviteBtn");
  await page.fill("#ctrlLabel", "ماما");
  await page.click("#ctrlGen");
  await page.waitForFunction(() => /\d{6}/.test((document.querySelector("#ctrlCodeVal") || {}).textContent || ""));
  assert.equal(await page.textContent("#ctrlCodeVal"), "246801");
  // the invite the server received grants app-lock powers and NOT screen/remote
  const perms = S.ctrlInvites.at(-1).permissions;
  assert.ok(perms.includes("LOCK_APP") && perms.includes("TEMP_LOCK"), "lock powers granted");
  assert.ok(!perms.includes("LOCK_DEVICE") && !perms.includes("START_SCREEN_SHARE"), "screen/remote not granted");
  await page.click("#ctrlDone");
  // simulate the person having redeemed → a controller row appears, then revoke it
  S.deviceLinks.push({ id: "dlX", device_id: "d1", user_id: "u2", role: "controller", status: "approved", permissions: perms, label: "ماما" });
  await page.evaluate(() => loadControllers("d1"));
  await page.waitForFunction(() => /ماما/.test(document.querySelector("#controllersList").textContent));
  await page.click('#controllersList [data-action="ctrl-revoke"]');
  await page.click("#mOk");
  await page.waitForFunction(() => /مفيش مسؤولين/.test(document.querySelector("#controllersList").textContent));
  assert.equal(S.deviceLinks.filter((l) => l.id === "dlX").length, 0, "link removed on revoke");
  await page.screenshot({ path: path.join(SHOTS, "18-controllers-owner.png"), fullPage: true });
});

await scenario("trusted controller (the person): redeem a code, controlled device is scoped", async (page) => {
  // a device owned by someone else, plus a pending invite for it
  S.devices.push({ id: "d3", name: "موبايل ماما", platform: "android", owner_id: "u2", last_seen_at: iso(NOW - 20000), created_at: iso(NOW - 5e6) });
  S.ctrlInvites.push({ code: "357913", device_id: "d3", permissions: ["PING", "GET_INSTALLED_APPS", "LOCK_APP", "UNLOCK_APP", "TEMP_LOCK", "BLOCK_APP", "ALLOW_APP"], label: "من بنتي" });
  try {
    await login(page);
    await page.waitForFunction(() => /Chrome/.test(document.querySelector("#homeTop").textContent));
    await page.evaluate(() => showPage("settings"));
    await page.fill("#ctrlRedeemCode", "357913");
    await page.click("#ctrlRedeemBtn");
    await toastHas(page, /اتفعّل/);
    // it jumps to the controlled device; it must read as a controller, not owner
    await page.waitForSelector("#devicePage:not(.hidden)");
    await page.waitForFunction(() => !document.querySelector("#ctrlBadge").classList.contains("hidden"));
    assert.match(await page.textContent("#ctrlBadge"), /مسؤول موثوق/);
    assert.ok(await page.$eval("#controllersCard", (e) => e.classList.contains("hidden")), "controller cannot manage controllers");
    assert.ok(await page.$eval("#deleteCard", (e) => e.classList.contains("hidden")), "controller cannot delete the device");
    // the quick grid is scoped: PING is offered, screen share / screenshot are not
    const quick = await page.$$eval("#quickGrid [data-type]", (b) => b.map((x) => x.dataset.type));
    assert.ok(quick.includes("PING"), "granted command shown");
    assert.ok(!quick.includes("START_SCREEN_SHARE") && !quick.includes("TAKE_SCREENSHOT"), "ungranted commands hidden");
    await page.screenshot({ path: path.join(SHOTS, "19-controller-view.png"), fullPage: true });
  } finally {
    // keep later scenarios clean
    S.devices = S.devices.filter((d) => d.id !== "d3");
    S.deviceLinks = []; S.ctrlInvites = [];
  }
});

await scenario("trusted controller (simple app mode): owns nothing → one easy lock screen", async (page) => {
  const savedDevices = S.devices, savedLinks = S.deviceLinks;
  // The signed-in person (u1) owns NO device and is an approved controller on one.
  S.devices = [{ id: "d9", name: "موبايل ليلى", platform: "android", owner_id: "u2", last_seen_at: iso(NOW - 20000), created_at: iso(NOW - 5e6) }];
  S.deviceLinks = [{ id: "dl9", device_id: "d9", user_id: "u1", role: "controller", status: "approved", permissions: ["GET_INSTALLED_APPS", "LOCK_APP", "UNLOCK_APP"], label: "ماما" }];
  try {
    await login(page);
    // the whole app collapses to the simple controller screen
    await page.waitForFunction(() => document.body.classList.contains("controller-mode"));
    assert.ok(await page.isHidden(".sidebar"), "full-app sidebar hidden for controller");
    assert.ok(await page.isHidden("#dtabs"), "device tabs hidden for controller");
    // it lands straight on the device's apps screen, no menus to get lost in
    await page.waitForSelector("#devicePage:not(.hidden)");
    await page.waitForFunction(() => !document.getElementById("dtab-apps").classList.contains("hidden"));
    assert.match(await page.textContent("#ctrlBadge"), /مسؤول موثوق/);
    // apps arrive (auto-fetched), and each app offers ONLY a lock/unlock toggle
    await page.click("#appsRefreshBtn");
    await page.waitForFunction(() => /Instagram/.test(document.querySelector("#appsList").textContent), null, { timeout: 12000 });
    const firstActs = await page.$$eval("#appsList .app >> nth=0 >> .acts button", (b) => b.map((x) => x.textContent.trim()));
    assert.equal(firstActs.length, 1, "exactly one action per app in simple mode");
    assert.ok(/إيقاف|تشغيل/.test(firstActs[0]), "it is the lock/unlock toggle");
    assert.ok(!(await page.$("#appsList [data-action=temp-lock]")), "no temp-lock in simple mode");
    assert.ok(!(await page.$("#appsList [data-type=BLOCK_APP]")), "no permanent block in simple mode");
    // the lock toggle actually sends a LOCK_APP command
    S.posted = [];
    await page.click("#appsList .app >> nth=0 >> .acts button");
    await page.waitForFunction(() => window.__e2e || true);
    await page.waitForTimeout(300);
    assert.ok(S.posted.some((x) => x[0] === "cmd" && (x[1] === "LOCK_APP" || x[1] === "UNLOCK_APP")), "toggle sent a lock/unlock command");
    await page.screenshot({ path: path.join(SHOTS, "21-controller-simple.png"), fullPage: true });
  } finally {
    S.devices = savedDevices; S.deviceLinks = savedLinks;
    await page.evaluate(() => { document.body.classList.remove("controller-mode"); }).catch(() => {});
  }
});

await scenario("planner: add a timed task, mark done, switch day, delete", async (page) => {
  await login(page);
  await page.waitForFunction(() => /Chrome/.test(document.querySelector("#homeTop").textContent));
  await page.evaluate(() => showPage("plan"));
  await page.waitForSelector("#page-plan:not(.hidden)");
  // add a block
  await page.fill("#planTitle", "مذاكرة");
  await page.fill("#planStart", "16:00");
  await page.fill("#planEnd", "17:30");
  await page.click("#planSaveBtn");
  await page.waitForFunction(() => /مذاكرة/.test(document.querySelector("#planList").textContent));
  assert.match(await page.textContent("#planList"), /16:00\s*–\s*17:30/);
  assert.match(await page.textContent("#planSummary"), /مهمة/);
  assert.equal(S.plans.length, 1, "block stored");
  // mark done → summary shows 1/1
  await page.click('#planList [data-action="plan-done"]');
  await page.waitForFunction(() => /١\s*\/\s*١|1\s*\/\s*1/.test(document.querySelector("#planSummary").textContent));
  assert.equal(S.plans[0].done, true, "done persisted");
  await page.screenshot({ path: path.join(SHOTS, "20-plan.png"), fullPage: true });
  // next day is empty (the block lives on its own day)
  await page.click('[data-action="plan-next"]');
  await page.waitForFunction(() => !document.querySelector("#planEmpty").classList.contains("hidden"));
  // back to today, delete it
  await page.click('[data-action="plan-prev"]');
  await page.waitForFunction(() => /مذاكرة/.test(document.querySelector("#planList").textContent));
  await page.click('#planList [data-action="plan-del"]');
  await page.click("#mOk");
  await page.waitForFunction(() => !document.querySelector("#planEmpty").classList.contains("hidden"));
  assert.equal(S.plans.length, 0, "block deleted");
});

for (const w of [360, 430, 768]) {
  await scenario(`responsive: no horizontal overflow at ${w}px across every page`, async (page) => {
    await login(page);
    await page.waitForFunction(() => /Chrome/.test(document.querySelector("#homeTop").textContent));
    for (const p of ["home", "devices", "usage", "productivity", "fitness", "notes", "plan", "sleep", "activity", "notifications", "settings"]) {
      await page.evaluate((x) => showPage(x), p);
      const ov = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(ov <= 1, `${p} overflows by ${ov}px at ${w}px`);
    }
    // the productivity sub-tabs must not overflow either
    await page.evaluate(() => showPage("productivity"));
    await page.click("#prodTabs [data-prodtab=exercise]");
    const ov = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(ov <= 1, `productivity/exercise overflows by ${ov}px at ${w}px`);
    // a device detail page too (long content across its tabs)
    await page.evaluate(() => openDevice("d1"));
    for (const t of ["overview", "usage", "apps"]) {
      await page.click(`[data-dtab=${t}]`);
      const o = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(o <= 1, `device ${t} overflows by ${o}px at ${w}px`);
    }
  }, { viewport: { width: w, height: 860 }, ctx: { isMobile: w < 900, hasTouch: w < 900 } });
}

await scenario("fitness & nutrition: month, targets, water, food log, weight, workout plan, library, calendar", async (page) => {
  await login(page);
  await page.click("[data-nav=fitness]");
  await page.waitForSelector("#page-fitness:not(.hidden)");
  // empty state prompts to start (no active month / plans yet)
  await page.waitForSelector("[data-fit=go-settings]");
  // --- create an active month ---
  await page.click("#fitTabs [data-fittab=fset]");
  await page.waitForSelector("[data-fit=month-new]");
  await page.click("[data-fit=month-new]");
  await page.fill("#moName", "شهر التجربة"); await page.fill("#moGoal", "إنقاص وزن");
  await page.click("#moSave");
  await page.waitForFunction(() => /شهر التجربة/.test(document.querySelector("#fitSettings").textContent));
  assert.match(await page.textContent("#fitSettings"), /شغّالة/);
  // water goal
  await page.fill("#setWater", "3000"); await page.click("[data-fit=set-save]");
  await toastHas(page, /اتحفظت/);
  // --- nutrition targets ---
  await page.click("#fitTabs [data-fittab=nutrition]");
  await page.click("[data-fit=ntab][data-t=plan]");
  await page.waitForSelector("#npK");
  await page.fill("#npK", "1800"); await page.fill("#npP", "120");
  await page.click("#npSave"); await toastHas(page, /اتحفظت/);
  // --- today: water + manual food log ---
  await page.click("[data-fit=ntab][data-t=today]");
  await page.waitForSelector("[data-fit=water-add]");
  await page.click("[data-fit=water-add][data-ml='500']");
  await page.waitForFunction(() => /مل/.test(document.querySelector("#fitNBody").textContent));
  await page.click("[data-fit=food-log]");
  await page.fill("#flName", "فراخ مشوية"); await page.fill("#flKcal", "300"); await page.fill("#flProt", "40");
  await page.click("#flSave");
  await page.waitForFunction(() => /فراخ مشوية/.test(document.querySelector("#fitNBody").textContent));
  // --- weight from the dashboard quick action ---
  await page.click("#fitTabs [data-fittab=dash]");
  await page.waitForSelector("[data-fit=log-weight]");
  await page.click("[data-fit=log-weight]");
  await page.fill("#wtKg", "70"); await page.click("#wtSave");
  await toastHas(page, /اتسجّل/);
  await page.waitForFunction(() => /٧٠/.test(document.querySelector("#fitDash").textContent));
  // --- workout plan + activate ---
  await page.click("#fitTabs [data-fittab=workouts]");
  await page.waitForSelector("[data-fit=wplan-new]");
  await page.click("[data-fit=wplan-new]");
  await page.fill("#wpName", "خطة ٣ أيام"); await page.click("#wpSave");
  await page.waitForFunction(() => /خطة ٣ أيام/.test(document.querySelector("#fitWBody").textContent));
  await page.click("[data-fit=wplan-activate]");
  await page.waitForFunction(() => /شغّالة/.test(document.querySelector("#fitWBody").textContent));
  // --- exercise library ---
  await page.click("[data-fit=wtab][data-t=library]");
  await page.waitForSelector("[data-fit=lib-new]");
  await page.click("[data-fit=lib-new]");
  await page.fill("#lbName", "سكوات"); await page.fill("#lbMuscle", "رجل"); await page.click("#lbSave");
  await page.waitForFunction(() => /سكوات/.test(document.querySelector("#fitWBody").textContent));
  // --- calendar renders a grid ---
  await page.click("#fitTabs [data-fittab=calendar]");
  await page.waitForFunction(() => document.querySelectorAll("#fitCalendar .fit-cal .cell").length > 20);
  // --- progress tab loads (weight chart area present) ---
  await page.click("#fitTabs [data-fittab=progress]");
  await page.waitForFunction(() => /وزنك الحالي/.test(document.querySelector("#fitProgress").textContent));
  await page.screenshot({ path: path.join(SHOTS, "23-fitness.png"), fullPage: true });
  // real rows were persisted to the mock
  assert.ok(S.fit.fit_months?.length === 1, "month stored");
  assert.ok(S.fit.fit_food_logs?.length === 1, "food log stored");
  assert.ok(S.fit.fit_weight_logs?.length === 1, "weight stored");
  assert.ok(S.fit.fit_workout_plans?.length === 1, "plan stored");
});

await scenario("native shell: session handed in via CMNative opens signed-in on fitness", async (page) => {
  // The phone/Windows app exposes window.CMNative before the page scripts
  // run (addInitScript mirrors that exact timing). No login should appear.
  await page.addInitScript(() => {
    window.CMNative = { get: () => JSON.stringify({ access_token: "access-1", refresh_token: "r1", page: "fitness" }) };
  });
  await page.goto(URL0);
  await page.waitForSelector("#appView:not(.hidden)");
  assert.ok(await page.isHidden("#authView"), "no login shown — opened already signed-in");
  await page.waitForSelector("#page-fitness:not(.hidden)");
  await page.waitForFunction(() => /اللياقة والتغذية|أكل النهارده|مفيش خطة/.test(document.querySelector("#fitDash")?.textContent || ""));
});

await browser.close(); server.close();
for (const r of results) console.log(r.join("  "));
const failed = results.filter((r) => r[0] === "FAIL").length;
console.log(`\n${results.length - failed}/${results.length} scenarios passed`);
process.exit(failed ? 1 : 0);
