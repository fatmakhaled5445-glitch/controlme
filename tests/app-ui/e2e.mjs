// The shared phone/Windows screens in a real browser, with the native side and
// the server faked. Usage: node tests/app-ui/e2e.mjs   (needs playwright)
import http from "node:http"; import fs from "node:fs"; import path from "node:path"; import { createRequire } from "node:module";
const require = createRequire(import.meta.url); const { chromium } = require("playwright");
const root = path.resolve(import.meta.dirname, "../../app-ui"), shots = path.join(import.meta.dirname, "shots"); fs.mkdirSync(shots, { recursive: true });
const types = { html: "text/html", js: "text/javascript", css: "text/css", woff2: "font/woff2" };
const web = http.createServer((q, r) => { const f = path.join(root, q.url.split("?")[0] === "/" ? "index.html" : q.url.split("?")[0]); if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); } r.writeHead(200, { "Content-Type": types[f.split(".").pop()] || "text/plain" }); r.end(fs.readFileSync(f)); }).listen(0);
const URL0 = `http://localhost:${web.address().port}/`, API = "http://localhost:9";
const day = (n) => { const d = new Date(); d.setHours(12); d.setDate(d.getDate() - n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : fail++; console.log((c ? "ok   " : "FAIL ") + m); };

export function server() {
  const db = {}; const s = { db, down: false, claims: 0, lock: null, log: [] };
  s.handle = async (route) => {
    const q = route.request(), u = new URL(q.url()), p = u.pathname, m = q.method(); if (s.down) return route.abort();
    const headers = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "*" }, send = (status, body) => route.fulfill({ status, headers, contentType: "application/json", body: body === undefined ? "" : JSON.stringify(body) });
    if (m === "OPTIONS") return send(200, {});
    const body = q.postData() ? JSON.parse(q.postData()) : null; s.log.push(m + " " + p);
    if (p === "/auth/v1/token" || p === "/auth/v1/signup") { if (body.password === "wrongwrong") return send(400, { error_code: "invalid_credentials" }); return send(200, { access_token: "a" + Math.random(), refresh_token: "r" + Math.random(), expires_in: 3600, user: { id: "u1", email: body.email || "f@x.com" } }); }
    if (p.startsWith("/auth/")) return send(200, {});
    if (p.endsWith("/pair/claim")) { s.claims++; (db.devices = db.devices || []).push({ id: "dev-new", name: body.device_name, platform: s.platform || "android", last_seen_at: new Date().toISOString() }); return send(200, {}); }
    if (p.includes("/rpc/")) { const f = p.split("/").pop();
      if (f === "my_lock") return send(200, s.lock); if (f === "create_lock_invite") { s.invited = body.p_name; return send(200, { ok: true, code: "482916" }); }
      if (f === "cancel_lock_partner") { s.lock.ends_at = body.p_cancel ? new Date(Date.now() + 864e5).toISOString() : null; return send(200, { ok: true }); } return send(200, null); }
    const t = p.split("/").pop(), rows = (db[t] = db[t] || []), id = (u.searchParams.get("id") || "").replace("eq.", "");
    if (m === "GET") return send(200, rows);
    if (s.refuse && s.refuse === t) return send(400, { message: "no" });
    if (m === "POST") { const o = rows.find((x) => x.id === body.id); o ? Object.assign(o, body) : rows.push({ created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...(t === "tasks" ? { done: false } : {}), ...body }); return send(201); }
    if (m === "PATCH") { rows.filter((x) => x.id === id).forEach((x) => Object.assign(x, body)); return send(204); }
    if (m === "DELETE") { db[t] = rows.filter((x) => id.startsWith("in.") ? !id.includes(x.id) : id ? x.id !== id : false); return send(204); }
  };
  return s;
}
// What the phone / computer answers.
export const nativeMock = ([platform, api, opts]) => {
  const w = window; w.calls = []; w.N = { linked: !!opts.linked, session: opts.session || "", perms: opts.perms || [], device_id: opts.linked ? "dev-a" : "", usage: opts.usage || [], ...opts.more };
  const reply = { info: () => ({ platform, version: "3.0.0", url: api, anon: "k", session: localStorage.getItem("S") || w.N.session }), "session.set": (a) => { localStorage.setItem("S", a.session); return {}; }, status: () => ({ linked: w.N.linked, rejected: false, device_id: w.N.device_id, perms: w.N.perms, fired: w.N.fired || [], startup: true }), usage: () => ({ days: w.N.usage }), "link.begin": () => ({ code: "123456", name: "موبايلي" }), "link.finish": () => { w.N.linked = true; w.N.device_id = "dev-new"; return { ok: true }; }, "dictate.start": () => { setTimeout(() => { CM.event("dictate", { text: "بكرة أكلم" }); CM.event("dictate", { text: "بكرة أكلم الدكتور", final: true, end: true }); }, 150); return { ok: true }; }, share: () => ({ ok: true }), icons: () => ({}), "alarm.test": (a) => { setTimeout(() => CM.event("ring", { alarm: a.alarm, snoozes: 0, test: true }), 20); return { ok: true }; } };
  w.answer = (m) => { m = JSON.parse(m); w.calls.push(m); const f = reply[m.name]; setTimeout(() => { const v = f ? f(m.args) : {}; if (platform === "windows") w.wv.forEach((h) => h({ data: { id: m.id, data: v } })); else CM.reply(m.id, v); }, 5); };
  // A camera that looks at a "sink", from a slightly different spot each time.
  navigator.mediaDevices.getUserMedia = async () => { const c = document.createElement("canvas"); c.width = 720; c.height = 960; const x = c.getContext("2d"), n = (w.cams = (w.cams || 0) + 1), d = () => { x.setTransform(1, 0, 0, 1, 0, 0); x.fillStyle = "#b9a58a"; x.fillRect(0, 0, 720, 960); x.translate(n * 9, n * 7); x.fillStyle = "#eee"; x.fillRect(120, 380, 480, 300); x.fillStyle = "#567"; x.beginPath(); x.ellipse(360, 520, 170, 90, 0, 0, 7); x.fill(); x.fillStyle = "#888"; x.fillRect(340, 260, 40, 170); x.fillStyle = "#c33"; x.fillRect(480, 300, 60, 90); x.fillStyle = "#223"; for (let i = 0; i < 6; i++) x.fillRect(40 + i * 110, 100, 60, 60); }; d(); setInterval(d, 100); return c.captureStream(15); };
  if (platform === "windows") { w.wv = []; const c = w.chrome = w.chrome || {}; Object.defineProperty(c, "webview", { value: { postMessage: w.answer, addEventListener: (_, h) => w.wv.push(h) } }); } else w.CMNative = { post: w.answer };
};
const SESSION = JSON.stringify({ access: "a", refresh: "r", uid: "u1", email: "f@x.com", exp: Date.now() + 36e5 });
const browser = await chromium.launch({ args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
export async function open(s, platform, opts, size) {
  const ctx = await browser.newContext({ viewport: size || { width: 390, height: 844 }, deviceScaleFactor: 1.5, locale: "ar-EG", permissions: ["camera"] }), page = await ctx.newPage();
  page.errors = []; page.on("pageerror", (e) => page.errors.push(e.message)); page.on("console", (m) => { if (m.type() === "error" && !/ERR_|Failed to load/.test(m.text())) page.errors.push(m.text()); });
  s.platform = platform; await page.route(API + "/**", s.handle); await page.route("https://api.github.com/**", (r) => r.fulfill({ json: { tag_name: "v3.0.0" } }));
  await page.addInitScript(nativeMock, [platform, API, opts || {}]); await page.goto(URL0); await page.waitForSelector("#app *"); await page.waitForTimeout(350); return page;
}
const tab = (p, n) => p.click(`nav >> text="${n}"`), shot = (p, n) => p.screenshot({ path: path.join(shots, n + ".png") }), W = (p, ms) => p.waitForTimeout(ms || 200);
const until = async (f, ms) => { const t0 = Date.now(); while (Date.now() - t0 < (ms || 4000)) { if (await f()) return true; await new Promise((r) => setTimeout(r, 40)); } return false; };
const app = (k, l, s) => ({ key: k, label: l, seconds: s, opens: 3 });

try {
  // ---- first run ----
  let s = server(), p = await open(s, "android");
  await shot(p, "01-login");
  await p.fill("[name=email]", "f@x.com"); await p.fill("[name=pw]", "wrongwrong"); await p.click("text=ادخل"); await p.waitForSelector("text=الإيميل أو الباسورد غلط");
  ok(await p.inputValue("[name=email]") === "f@x.com", "a wrong password keeps the email and says why");
  await p.fill("[name=pw]", "rightright"); await p.click("text=ادخل"); await p.waitForSelector("text=مهام النهارده");
  ok(await until(() => s.claims === 1), "signing in links the device by itself, no codes");
  await W(p, 500); await tab(p, "اليوم"); await p.click('[aria-label="أجهزتي"]'); await p.waitForSelector("text=موبايلي (ده)"); ok(true, "the device shows as this one"); await shot(p, "02-devices");
  await p.click('[aria-label="رجوع"]');

  // ---- tasks ----
  await p.click("text=ضيف مهمة"); await p.fill(".sheet [name=v]", "أدفع فاتورة النت <b>"); await p.keyboard.press("Enter"); await p.fill(".sheet [name=v]", "مكالمة الساعة 3"); await p.keyboard.press("Enter"); await p.keyboard.press("Escape");
  ok(await until(() => s.db.tasks?.length === 2), "two tasks in a row reach the server"); ok(await p.locator(".task b").count() === 0, "typed HTML stays text");
  await p.click('[role=checkbox]:has-text("مكالمة")'); ok(await until(() => s.db.tasks.find((x) => x.title.startsWith("مكالمة")).done === true), "ticking a task saves"); await p.waitForSelector("text=باقي 1");
  await p.click('[aria-label="تعديل مكالمة الساعة 3"]'); await p.click("text=امسح"); await p.waitForSelector("text=اتمسحت"); await p.click("text=رجّعها"); ok(await until(() => s.db.tasks.length === 2 && s.db.tasks.some((x) => x.title.startsWith("مكالمة"))), "delete can be undone");

  // ---- offline ----
  s.down = true; await p.click("text=ضيف مهمة"); await p.fill(".sheet [name=v]", "من غير نت"); await p.keyboard.press("Enter"); await p.keyboard.press("Escape"); await p.waitForSelector("text=من غير نت"); await W(p, 400);
  await p.reload(); await p.waitForSelector("text=من غير نت"); ok(true, "typed offline, survives closing the app");
  s.down = false; await p.evaluate(() => CM.sync()); ok(await until(() => s.db.tasks.some((x) => x.title === "من غير نت")), "and is sent when the network returns");
  s.refuse = "tasks"; await p.evaluate(() => CM.add("tasks", { title: "مرفوضة", done: false })); await p.waitForSelector("text=فيه حاجة ما اتحفظتش"); s.refuse = ""; await p.evaluate(() => CM.add("tasks", { title: "بعدها", done: false })); ok(await until(() => s.db.tasks.some((x) => x.title === "بعدها")), "one refused row does not block the rest");
  await p.evaluate(() => CM.t("tasks").filter((x) => x.title === "بعدها").forEach((x) => CM.del("tasks", x.id)));

  // ---- notes ----
  await p.click("text=قول فكرة"); ok(await until(async () => (await p.inputValue("textarea")) === "بكرة أكلم الدكتور"), "speech is typed for you"); await shot(p, "03-note"); await p.type("textarea", " بعد الضهر"); await p.keyboard.press("Escape");
  ok(await until(() => s.db.notes?.[0]?.body === "بكرة أكلم الدكتور بعد الضهر"), "closing the note keeps it");
  await p.click('button:has-text("النوت")'); await p.click("text=اكتب بالكيبورد"); await p.fill("textarea", "طلبات البيت\nلبن، عيش، جبنة"); await p.click("text=تمام"); ok(await until(() => s.db.notes.length === 2), "typed note saved"); await W(p); await shot(p, "04-notes");
  await p.click('.card:has-text("بكرة أكلم")'); await p.click("text=ثبّتها"); ok(await until(() => s.db.notes[0].pinned === true), "pinning works");

  // ---- alarm ----
  await tab(p, "المنبّه"); await p.click("text=اضبط منبّه"); await shot(p, "05-alarm-set"); await p.selectOption("[name=h]", "7"); await p.selectOption("[name=m]", "30"); await p.selectOption("[name=ap]", "0"); for (const d of ["الأحد", "الاتنين"]) await p.click(`.sheet [aria-label="${d}"]`); await p.click("text=حفظ");
  ok(await until(() => s.db.alarms?.[0]?.hour === 7 && s.db.alarms[0].minute === 30 && s.db.alarms[0].days.join() === "7,1"), "alarm saved with ISO days"); const push = () => p.evaluate(() => calls.filter((c) => c.name === "alarms.set").at(-1).args);
  ok(await until(async () => { const a = await push(); return a.alarms.length === 1 && !a.pending; }), "the phone is told to ring");
  await p.click('[aria-label="منبّه جديد"]'); await p.selectOption("[name=h]", "12"); await p.selectOption("[name=ap]", "0"); await p.click(".sheet >> text=يصوّر حاجة"); await p.click("text=حفظ"); await p.waitForSelector("text=صوّر الحاجة الأول"); ok(true, "photo alarm needs a picture first");
  await p.click("[data-shot]"); await W(p, 900); await shot(p, "05b-camera"); await p.click(".cam ~ .btn >> nth=0"); ok(await until(async () => await p.locator('.sheet img[alt="الصورة المطلوبة"]').count() === 1), "picture taken"); await p.click('.sheet:has([name=h]) >> text="حفظ"');
  ok(await until(() => { const a = s.db.alarms.find((x) => x.mission === "photo"); return a && a.hour === 0 && a.mission_data.ref.length === 2; }), "midnight is hour 0 and the picture is saved"); await W(p); await shot(p, "06-alarm");
  await p.click('[role=switch] >> nth=0'); ok(await until(async () => (await push()).alarms.some((a) => !a.enabled)), "switching off reaches the phone");
  // ringing: math
  const solve = async () => { const [a, o, b] = (await p.textContent(".q")).split(" "); return String(o === "+" ? +a + +b : o === "×" ? a * b : a - b); };
  const al = s.db.alarms.find((x) => x.mission === "math"); await p.evaluate((a) => CM.event("ring", { alarm: a, snoozes: 1 }), al); await p.waitForSelector(".ring"); await shot(p, "07-ring");
  await p.click('[data-k="1"]'); await p.click('[data-k="1"]'); await p.click('[data-k="1"]'); await p.click('[data-k="1"]'); await p.click('[data-k="ok"]'); await p.waitForSelector("text=غلط"); ok(!(await p.evaluate(() => calls.some((c) => c.name === "alarm.stop"))), "a wrong answer does not stop it");
  ok(await p.evaluate(() => CM.back()) === true && await p.locator(".ring").count() === 1, "the back button does not escape it");
  for (let i = 0; i < 3; i++) { for (const c of await solve()) await p.keyboard.press(c); await p.keyboard.press("Enter"); } await p.waitForSelector("text=المنبّه وقف"); ok(await p.evaluate(() => calls.filter((c) => c.name === "alarm.stop").length) === 1, "three right answers stop it"); await p.click("text=افتح يومي");
  await p.evaluate((a) => CM.event("ring", { alarm: a, snoozes: 1 }), al); await p.click("text=5 دقايق كمان"); ok(await p.evaluate(() => calls.some((c) => c.name === "alarm.snooze")) && await p.locator(".ring").count() === 0, "snooze"); await p.evaluate((a) => CM.event("ring", { alarm: a, snoozes: 0 }), al); ok(await p.locator("text=5 دقايق كمان").count() === 0, "no snooze when none is left"); await p.evaluate(() => CM.event("ring.over"));
  // ringing: photo (Chromium's fake camera shows the same moving picture)
  await p.evaluate((a) => CM.event("ring", { alarm: a, snoozes: 0 }), s.db.alarms.find((x) => x.mission === "photo")); await W(p, 700); await shot(p, "08-ring-photo"); ok(await until(async () => await p.locator("text=المنبّه وقف").count() === 1, 15000), "seeing the same thing stops it"); await p.click("text=افتح يومي");
  // ringing: shake + type
  await p.evaluate((a) => CM.event("ring", { alarm: { ...a, mission: "shake" }, snoozes: 0 }), al); await p.evaluate(async () => { for (let i = 0; i < 64; i++) { window.dispatchEvent(new DeviceMotionEvent("devicemotion", { accelerationIncludingGravity: { x: i % 2 ? 25 : 0, y: 9.8, z: 0 } })); await new Promise((r) => setTimeout(r, 100)); } }); ok(await p.locator("text=المنبّه وقف").count() === 1, "30 shakes stop it"); await p.click("text=افتح يومي");
  await p.evaluate((a) => CM.event("ring", { alarm: { ...a, mission: "type" }, snoozes: 0 }), al); const line = await p.textContent(".ring .wht"); await p.fill(".ring textarea", line.slice(3)); await p.click(".ring >> text=تم"); await p.waitForSelector("text=مش زيها"); await p.fill(".ring textarea", line.replace("ا", "أ") + " "); await p.click('.ring button:has-text("تم")'); ok(await p.locator("text=المنبّه وقف").count() === 1, "typing the line stops it, hamza aside"); await p.click("text=افتح يومي");
  await p.evaluate((id) => { N.fired = [id]; CM.event("resume"); }, s.db.alarms.find((x) => !x.days.length).id); ok(await until(() => s.db.alarms.find((x) => !x.days.length).enabled === false), "a one-time alarm switches off after it rang");

  // ---- workout ----
  await tab(p, "التمرين"); await p.click('[aria-label="تمرين جديد"]'); await p.fill("[name=name]", "بنش بريس"); await p.fill("[name=weight]", "40"); await p.fill("[name=reps]", "10"); await p.click("text=حفظ"); await p.waitForSelector("text=وزن 40 كجم، 10 عدّات"); await p.click('[aria-label="تمرين جديد"]'); await p.fill("[name=name]", "بلانك"); await p.fill("[name=reps]", ""); await p.fill("[name=sec]", "45"); await p.fill("[name=sets]", "2"); await p.click("text=حفظ");
  await p.click("text=سمّي اليوم"); await p.fill(".sheet [name=v]", "صدر"); await p.click("text=حفظ"); for (let i = 0; i < 3; i++) { await p.click('.count:has-text("/ 3")'); await W(p, 60); }
  ok(await until(() => s.db.fit_session_sets?.length === 3 && s.db.fit_workout_sessions.length === 1 && s.db.fit_workout_plans.length === 1 && s.db.fit_workout_days.length === 1), "sets are recorded in one session, one plan"); await W(p); await shot(p, "09-gym"); await p.click(".count.full"); ok(await until(() => s.db.fit_session_sets.length === 0), "tapping a full counter starts over"); await p.click("text=خلصت التمرين"); ok(await until(() => !!s.db.fit_workout_sessions[0].finished_at), "finish");

  // ---- food ----
  await tab(p, "الأكل"); for (const [c, n, r] of [["فطار", "فول وبيض", "every"], ["غدا", "فراخ ورز وسلطة", "day"], ["سناك", "زبادي", "once"]]) { await p.click('[aria-label="وجبة جديدة"]'); await p.click(`.sheet >> text="${c}"`); await p.fill("[name=name]", n); await p.selectOption("[name=rep]", r); await p.click("text=حفظ"); }
  await p.click('[role=checkbox]:has-text("فول")'); ok(await until(() => s.db.fit_food_logs?.length === 2 && s.db.fit_meals.length === 2), "planned meals and eaten meals"); await p.click('[aria-label="كوباية 5"]'); ok(await until(() => s.db.fit_water_logs?.length === 5), "water"); await W(p); await p.click('[aria-label="كوباية 3"]'); ok(await until(() => s.db.fit_water_logs.length === 3), "water back"); await W(p); await shot(p, "10-food"); await p.click("text=رتّب أكل الأسبوع"); await W(p); await shot(p, "11-week"); await tab(p, "اليوم"); await shot(p, "12-home"); ok(p.errors.length === 0, "no script errors: " + p.errors.join("; ")); await p.context().close();

  // ---- usage, locks: a phone that was already linked ----
  const filled = () => { const s = server(); s.db.devices = [{ id: "dev-a", name: "موبايلي", platform: "android", last_seen_at: new Date().toISOString() }, { id: "dev-b", name: "اللابتوب", platform: "windows", last_seen_at: new Date().toISOString() }];
    s.db.usage_daily = []; for (let i = 0; i < 7; i++) { s.db.usage_daily.push({ device_id: "dev-a", day: day(i), app_key: "old", app_label: "Old", seconds: 9999 }, { device_id: "dev-b", day: day(i), app_key: "chrome.exe", app_label: "Google Chrome", seconds: 1500 + i * 300 }, { device_id: "dev-b", day: day(i), app_key: "winword.exe", app_label: "Microsoft Word", seconds: 1500 }); }
    s.db.app_rules = [{ id: "r1", device_id: "dev-a", package_name: "com.instagram.android", app_label: "Instagram", action: "block", schedule: { until: new Date(Date.now() + 36e5).toISOString() } }, { id: "r2", device_id: "dev-a", package_name: "com.tiktok", app_label: "TikTok", action: "block", schedule: null }, { id: "r3", device_id: "dev-a", package_name: "yt", app_label: "YouTube", action: "block", schedule: { start: "23:00", end: "07:00" } }, { id: "r4", device_id: "dev-a", package_name: "x", app_label: "Finished", action: "block", schedule: { until: "2020-01-01T00:00:00Z" } }];
    s.db.usage_limits = [{ device_id: "dev-a", app_key: "fb", app_label: "Facebook", daily_minutes: 30 }]; s.db.tasks = [{ id: "t1", title: "أرد على الإيميلات", done: true, done_at: new Date().toISOString(), created_at: "1" }, { id: "t2", title: "أدفع فاتورة النت", done: false, created_at: "2" }, { id: "t3", title: "مكالمة الساعة 3", done: false, created_at: "3" }]; s.db.alarms = [{ id: "al", hour: 7, minute: 0, days: [1, 2, 3, 4, 7], mission: "math", mission_data: {}, snooze: 1, on_phone: true, on_pc: false, enabled: true, label: "" }]; return s; };
  const mineDays = Array.from({ length: 7 }, (_, i) => ({ day: day(i), apps: [app("ig", "Instagram", 3300 + i * 500), app("yt", "YouTube", 2700), app("com.android.chrome", "Chrome", 600), app("wa", "WhatsApp", 1500), app("s", "Settings", 20)] }));
  s = filled(); p = await open(s, "android", { linked: true, session: SESSION, usage: mineDays, perms: [{ key: "usage", ok: false, title: "بيانات الاستخدام", why: "عشان نحسب وقت كل تطبيق" }, { key: "overlay", ok: true, title: "الظهور فوق التطبيقات", why: "عشان القفل يشتغل" }] });
  ok(s.claims === 0, "an already linked phone is left alone"); await p.waitForSelector("text=حساب الاستخدام واقف"); await shot(p, "13-home-full"); await tab(p, "الاستخدام"); await W(p, 300); const total = await p.textContent("main section div div"); ok(total === "3س 5د", "all devices = this phone's own live numbers + the laptop: " + total); await shot(p, "14-usage");
  ok(await p.locator('.app:has-text("Chrome")').count() === 1, "the same app on two devices is one line"); await p.click("text=اللابتوب"); ok(await p.textContent("main section div div") === "50د", "laptop only"); await p.click('.week button >> nth=5'); await p.waitForSelector("text=امبارح"); ok(await p.textContent("main section div div") === "55د", "yesterday");
  await p.click("text=التطبيقات المقفولة"); await W(p); ok(await p.locator('button:has-text("افتح")').count() === 4 && await p.locator("text=Finished").count() === 0, "locks listed, finished one gone"); await p.click("text=ادعي حد"); await p.fill(".sheet [name=v]", "أحمد"); await p.click("text=هات الكود"); await p.waitForSelector("text=482916"); await shot(p, "15-invite"); s.lock = { name: "أحمد", accepted_at: "x", ends_at: null }; ok(await until(async () => await p.locator("text=أحمد، من موقع الويب").count() === 1, 9000), "the screen notices when they accept");
  await p.waitForTimeout(3500); ok(await p.locator('main .link:has-text("افتح")').count() === 0, "locked by someone: no open buttons here"); await shot(p, "16-locked"); await p.click("text=إلغاء صلاحية أحمد"); await p.click("text=ابدأ الإلغاء"); await p.waitForSelector("text=الإلغاء هيتنفذ"); ok(true, "cancel shows when it takes effect"); await p.click("text=ارجع في الإلغاء"); await p.waitForSelector("text=إلغاء صلاحية أحمد"); ok(p.errors.length === 0, "no script errors: " + p.errors.join("; ")); await tab(p, "اليوم"); await p.click('[aria-label="الإعدادات"]'); await shot(p, "17-settings"); await p.context().close();

  // small phone: nothing sticks out sideways
  p = await open(filled(), "android", { linked: true, session: SESSION, usage: mineDays }, { width: 320, height: 640 }); let wide = []; for (const n of ["اليوم", "المنبّه", "التمرين", "الأكل", "الاستخدام"]) { await tab(p, n); await W(p, 80); if (await p.evaluate(() => { const m = document.querySelector("main"); return m.scrollWidth > m.clientWidth + 1; })) wide.push(n); } ok(!wide.length, "320px wide: no sideways scroll " + wide); await p.context().close();

  // ---- Windows ----
  s = filled(); p = await open(s, "windows", { linked: true, session: SESSION, usage: [{ day: day(0), apps: [app("chrome.exe", "Google Chrome", 4000)] }], more: { device_id: "dev-b" } }, { width: 1180, height: 760 }); await shot(p, "20-win-home"); ok(await p.locator("nav button:visible").count() === 9, "Windows shows every section at the side"); for (const [n, f] of [["المنبّه", "21-win-alarm"], ["الاستخدام", "22-win-usage"], ["المقفولة", "23-win-locked"], ["نوت", "24-win-notes"], ["الإعدادات", "25-win-settings"]]) { await tab(p, n); await W(p, 150); await shot(p, f); }
  await tab(p, "المنبّه"); await p.click('[aria-label="منبّه جديد"]'); await shot(p, "26-win-sheet"); await p.keyboard.press("Escape"); await p.evaluate((a) => CM.event("ring", { alarm: { ...a, mission: "photo" }, snoozes: 1 }), s.db.alarms[0]); ok(await p.locator(".ring .q").count() === 1, "photo alarm on a computer asks sums instead"); await shot(p, "27-win-ring"); ok(p.errors.length === 0, "no script errors: " + p.errors.join("; "));
} catch (e) { fail++; console.log("FAIL stopped:", e.message.split("\n").slice(0, 6).join("\n")); }
await browser.close(); web.close(); console.log(`passed ${pass}, failed ${fail}`); process.exit(fail ? 1 : 0);
