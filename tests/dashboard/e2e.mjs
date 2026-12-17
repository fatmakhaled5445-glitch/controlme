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
function freshState() {
  return {
    users: { "a@x.com": "secret1" },
    devices: [
      { id: "d1", name: "موبايل الشغل", platform: "android", model: "Pixel 8", last_seen_at: iso(NOW - 30000), agent_version: "android-0.4.2", created_at: iso(NOW - 9e6) },
      { id: "d2", name: "لابتوب <b>البيت</b>", platform: "windows", last_seen_at: iso(NOW - 3600e3), agent_version: "windows-0.3.3", created_at: iso(NOW - 8e6) },
    ],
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
  if (p === "/rest/v1/activity_logs") return [200, S.activity.filter((a) => !q.get("device_id") || a.device_id === eqv("device_id"))];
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
  if (fn === "/device/screen-frame") return [200, { sharing: false, jpeg_base64: null }];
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

await scenario("device page: commands, cancel, failed hint, screen-share consent message", async (page) => {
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
  await page.click("[data-action=send][data-type=START_SCREEN_SHARE]");
  await toastHas(page, /موافقة صاحب الجهاز/);
  await page.click("[data-action=send][data-type=TAKE_SCREENSHOT]");
  await toastHas(page, /لقطة شاشة/);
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
  const pages = [["home"], ["devices"], ["activity"], ["settings"]];
  for (const [p] of pages) {
    await page.click(`#mobNav [data-nav=${p}]`);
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

await browser.close(); server.close();
for (const r of results) console.log(r.join("  "));
const failed = results.filter((r) => r[0] === "FAIL").length;
console.log(`\n${results.length - failed}/${results.length} scenarios passed`);
process.exit(failed ? 1 : 0);
