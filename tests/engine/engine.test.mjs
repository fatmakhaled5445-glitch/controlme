// Route-level tests for supabase/functions/command-engine/index.ts.
// Run: node --import ./register.mjs --test engine.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { db, resetDb } from "./fake-supabase.mjs";

let handler;
globalThis.Deno = {
  env: { get: (k) => ({ SUPABASE_URL: "http://x", SUPABASE_SERVICE_ROLE_KEY: "svc" })[k] },
  serve: (h) => { handler = h; },
};
await import("../../backend/supabase/functions/command-engine/index.ts");

const BASE = "http://x/functions/v1/command-engine";
async function call(method, path, { auth, body, headers = {} } = {}) {
  const h = { "Content-Type": "application/json", ...headers };
  if (auth) h.Authorization = "Bearer " + auth;
  const res = await handler(new Request(BASE + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined }));
  return { status: res.status, body: await res.json().catch(() => null) };
}
function user(id, email) { db.users[id] = { id, email, jwt: "jwt-" + id }; return "jwt-" + id; }

// Full pairing: device starts, owner claims, device approves, token delivered once.
async function pair(ownerJwt, platform = "android", name = "Phone") {
  const s = await call("POST", "/pair/start", { body: { platform, device_info: { model: "Pixel" } } });
  assert.equal(s.status, 201);
  assert.match(s.body.code, /^\d{6}$/);
  const hdr = { "x-pair-secret": s.body.pair_secret };
  const c = await call("POST", "/pair/claim", { auth: ownerJwt, body: { code: s.body.code, device_name: name } });
  assert.equal(c.status, 200);
  const st = await call("GET", `/pair/status?pairing_id=${s.body.pairing_id}`, { headers: hdr });
  assert.equal(st.body.status, "claimed");
  const ap = await call("POST", "/pair/approve", { headers: hdr, body: { pairing_id: s.body.pairing_id } });
  assert.equal(ap.status, 200);
  const done = await call("GET", `/pair/status?pairing_id=${s.body.pairing_id}`, { headers: hdr });
  assert.equal(done.body.status, "approved");
  assert.ok(done.body.token?.startsWith("cm_live_"));
  return { deviceId: done.body.device_id, token: done.body.token, pairing: s.body, hdr };
}

test.beforeEach(() => resetDb());

test("rejects unauthenticated calls and unknown routes", async () => {
  assert.equal((await call("GET", "/commands?device_id=x")).status, 401);
  const owner = user("u1", "o@x");
  assert.equal((await call("GET", "/nope", { auth: owner })).status, 404);
  assert.equal((await call("OPTIONS", "/commands")).status, 200);
});

test("pairing: happy path, claimed email shown, token delivered exactly once", async () => {
  const owner = user("u1", "owner@x");
  const s = await call("POST", "/pair/start", { body: { platform: "android" } });
  const hdr = { "x-pair-secret": s.body.pair_secret };
  await call("POST", "/pair/claim", { auth: owner, body: { code: s.body.code, device_name: "موبايل" } });
  const st = await call("GET", `/pair/status?pairing_id=${s.body.pairing_id}`, { headers: hdr });
  assert.equal(st.body.controller_email, "owner@x");
  await call("POST", "/pair/approve", { headers: hdr, body: { pairing_id: s.body.pairing_id } });
  const first = await call("GET", `/pair/status?pairing_id=${s.body.pairing_id}`, { headers: hdr });
  assert.ok(first.body.token);
  assert.equal(db.tables.devices.length, 1);
  assert.equal(db.tables.devices[0].name, "موبايل");
  // pairing row deleted: a replay gets no token — since the 2026-12-17
  // pairing fix it hears "expired" (200) so a device still holding the
  // code shows a fresh one instead of a dead code; never a second token.
  const again = await call("GET", `/pair/status?pairing_id=${s.body.pairing_id}`, { headers: hdr });
  assert.equal(again.status, 200);
  assert.equal(again.body.status, "expired");
  assert.equal(again.body.token, undefined);
});

test("pairing: wrong secret, invalid platform, bad code format, rate limit", async () => {
  const owner = user("u1", "o@x");
  assert.equal((await call("POST", "/pair/start", { body: { platform: "ios" } })).status, 400);
  const s = await call("POST", "/pair/start", { body: { platform: "windows" } });
  assert.equal((await call("GET", `/pair/status?pairing_id=${s.body.pairing_id}`, { headers: { "x-pair-secret": "cm_pair_wrong" } })).status, 401);
  assert.equal((await call("POST", "/pair/claim", { auth: owner, body: { code: "12ab", device_name: "x" } })).status, 400);
  assert.equal((await call("POST", "/pair/claim", { body: { code: "123456", device_name: "x" } })).status, 401);
  const wrong = s.body.code === "000000" ? "000001" : "000000";
  for (let i = 0; i < 5; i++) {
    assert.equal((await call("POST", "/pair/claim", { auth: owner, body: { code: wrong, device_name: "x" } })).status, 404);
  }
  // now even the right code is refused until the window passes
  assert.equal((await call("POST", "/pair/claim", { auth: owner, body: { code: s.body.code, device_name: "x" } })).status, 429);
});

test("pairing: device can reject; approve before claim is refused", async () => {
  const s = await call("POST", "/pair/start", { body: { platform: "android" } });
  const hdr = { "x-pair-secret": s.body.pair_secret };
  assert.equal((await call("POST", "/pair/approve", { headers: hdr, body: { pairing_id: s.body.pairing_id } })).status, 409);
  assert.equal((await call("POST", "/pair/reject", { headers: hdr, body: { pairing_id: s.body.pairing_id } })).status, 200);
  assert.equal((db.tables.pairing_codes ?? []).length, 0);
});

test("command lifecycle: issue -> poll -> delivered -> executing -> success, honest transitions", async () => {
  const owner = user("u1", "o@x");
  const { deviceId, token } = await pair(owner);
  const hb = await call("POST", "/device/heartbeat", { auth: token, body: { agent_version: "android-0.4.2" } });
  assert.equal(hb.status, 200);
  assert.equal(db.tables.devices[0].agent_version, "android-0.4.2");

  const c = await call("POST", "/commands", { auth: owner, body: { device_id: deviceId, type: "PING" } });
  assert.equal(c.status, 201);
  assert.equal(c.body.command.status, "pending");
  assert.equal(c.body.fcm, "skipped");
  const id = c.body.command.id;

  const poll = await call("GET", "/commands?status=pending,delivered,executing", { auth: token });
  assert.equal(poll.body.commands.length, 1);

  for (const s of ["delivered", "executing", "success"]) {
    const a = await call("POST", `/commands/${id}/ack`, { auth: token, body: { status: s, result: s === "success" ? { ok: true } : undefined } });
    assert.equal(a.status, 200, s);
    assert.equal(a.body.command.status, s);
  }
  // idempotent re-ack of the terminal outcome; any other move is refused
  assert.equal((await call("POST", `/commands/${id}/ack`, { auth: token, body: { status: "success" } })).status, 200);
  assert.equal((await call("POST", `/commands/${id}/ack`, { auth: token, body: { status: "failed" } })).status, 409);
  assert.equal((await call("POST", `/commands/${id}/ack`, { auth: token, body: { status: "bogus" } })).status, 400);
});

test("backward transition refused; forward jump allowed; late progress ack expires", async () => {
  const owner = user("u1", "o@x");
  const { deviceId, token } = await pair(owner);
  const c1 = (await call("POST", "/commands", { auth: owner, body: { device_id: deviceId, type: "PING" } })).body.command.id;
  await call("POST", `/commands/${c1}/ack`, { auth: token, body: { status: "executing" } });
  assert.equal((await call("POST", `/commands/${c1}/ack`, { auth: token, body: { status: "delivered" } })).status, 409);
  const c2 = (await call("POST", "/commands", { auth: owner, body: { device_id: deviceId, type: "PING" } })).body.command.id;
  assert.equal((await call("POST", `/commands/${c2}/ack`, { auth: token, body: { status: "success" } })).body.command.status, "success");
  const c3 = (await call("POST", "/commands", { auth: owner, body: { device_id: deviceId, type: "PING" } })).body.command.id;
  db.tables.commands.find((x) => x.id === c3).expires_at = new Date(Date.now() - 1000).toISOString();
  assert.equal((await call("POST", `/commands/${c3}/ack`, { auth: token, body: { status: "delivered" } })).body.command.status, "expired");
});

test("every command type the dashboard sends is accepted", async () => {
  const owner = user("u1", "o@x");
  const { deviceId } = await pair(owner);
  const app = { package_name: "com.example" };
  const sends = [
    ["PING", {}], ["LOCK_DEVICE", {}], ["PRESS_HOME", {}], ["PRESS_BACK", {}],
    ["GET_INSTALLED_APPS", {}], ["GET_USAGE", {}],
    ["LOCK_APP", app], ["UNLOCK_APP", app], ["BLOCK_APP", app], ["ALLOW_APP", app],
    ["TEMP_LOCK", { ...app, duration_seconds: 600 }],
  ];
  for (const [type, payload] of sends) {
    const r = await call("POST", "/commands", { auth: owner, body: { device_id: deviceId, type, payload } });
    assert.equal(r.status, 201, `${type}: ${JSON.stringify(r.body)}`);
  }
});

test("payload validation", async () => {
  const owner = user("u1", "o@x");
  const { deviceId } = await pair(owner);
  const bad = async (body) => (await call("POST", "/commands", { auth: owner, body })).status;
  assert.equal(await bad({ device_id: deviceId }), 400);
  assert.equal(await bad({ device_id: deviceId, type: "FORMAT_DISK" }), 400);
  assert.equal(await bad({ device_id: deviceId, type: "LOCK_APP", payload: {} }), 400);
  assert.equal(await bad({ device_id: deviceId, type: "TEMP_LOCK", payload: { package_name: "a" } }), 400);
  assert.equal(await bad({ device_id: deviceId, type: "TEMP_LOCK", payload: { package_name: "a", duration_seconds: 0 } }), 400);
  assert.equal(await bad({ device_id: deviceId, type: "PING", expires_in_seconds: 5 }), 400);
  assert.equal(await bad({ device_id: deviceId, type: "PING", payload: "oops" }), 400);
  assert.equal(await bad({ device_id: "missing", type: "PING" }), 404);
  const r = await handler(new Request(BASE + "/commands", { method: "POST", headers: { Authorization: "Bearer " + owner }, body: "{not json" }));
  assert.equal(r.status, 400);
});

test("isolation: another account and device tokens cannot command a device", async () => {
  const owner = user("u1", "o@x");
  const other = user("u2", "x@x");
  const { deviceId, token } = await pair(owner);
  assert.equal((await call("POST", "/commands", { auth: other, body: { device_id: deviceId, type: "PING" } })).status, 403);
  assert.equal((await call("POST", "/commands", { auth: token, body: { device_id: deviceId, type: "PING" } })).status, 403);
  assert.equal((await call("GET", `/commands?device_id=${deviceId}`, { auth: other })).status, 403);
  const id = (await call("POST", "/commands", { auth: owner, body: { device_id: deviceId, type: "PING" } })).body.command.id;
  assert.equal((await call("POST", `/commands/${id}/ack`, { auth: other, body: { status: "success" } })).status, 403);
  assert.equal((await call("POST", `/commands/${id}/cancel`, { auth: other })).status, 403);
  // a second device's token cannot touch the first device's commands
  const second = await pair(owner, "windows", "Laptop");
  assert.equal((await call("POST", `/commands/${id}/ack`, { auth: second.token, body: { status: "success" } })).status, 403);
  assert.equal((await call("GET", `/commands?device_id=${deviceId}`, { auth: second.token })).status, 403);
});

test("cancel: only pending; device running it anyway is recorded truthfully", async () => {
  const owner = user("u1", "o@x");
  const { deviceId, token } = await pair(owner);
  const id = (await call("POST", "/commands", { auth: owner, body: { device_id: deviceId, type: "PING" } })).body.command.id;
  assert.equal((await call("POST", `/commands/${id}/cancel`, { auth: owner })).status, 200);
  const ran = await call("POST", `/commands/${id}/ack`, { auth: token, body: { status: "success" } });
  assert.equal(ran.body.command.status, "success");
  assert.match(ran.body.command.error, /RAN_AFTER_CANCEL/);
  const id2 = (await call("POST", "/commands", { auth: owner, body: { device_id: deviceId, type: "PING" } })).body.command.id;
  await call("POST", `/commands/${id2}/ack`, { auth: token, body: { status: "delivered" } });
  assert.equal((await call("POST", `/commands/${id2}/cancel`, { auth: owner })).status, 409);
});

test("BLOCK_APP / ALLOW_APP persist as one rule", async () => {
  const owner = user("u1", "o@x");
  const { deviceId, token } = await pair(owner);
  for (let i = 0; i < 2; i++) await call("POST", "/commands", { auth: owner, body: { device_id: deviceId, type: "BLOCK_APP", payload: { package_name: "com.tiktok" } } });
  let rules = (await call("GET", "/device/rules", { auth: token })).body.rules;
  assert.equal(rules.length, 1);
  assert.equal(rules[0].action, "block");
  await call("POST", "/commands", { auth: owner, body: { device_id: deviceId, type: "ALLOW_APP", payload: { app_id: "com.tiktok" } } });
  rules = (await call("GET", "/device/rules", { auth: token })).body.rules;
  assert.equal(rules.length, 0);
});

test("usage upload: validation, clamping, limits ride along with rules", async () => {
  const owner = user("u1", "o@x");
  const { deviceId, token } = await pair(owner);
  const today = new Date().toISOString().slice(0, 10);
  assert.equal((await call("POST", "/device/usage", { auth: token, body: { day: "2020-01-01", items: [] } })).status, 400);
  assert.equal((await call("POST", "/device/usage", { auth: token, body: { day: "nope" } })).status, 400);
  const up = await call("POST", "/device/usage", { auth: token, body: { day: today, items: [
    { app_key: "com.a", app_label: "A", seconds: 120 }, { app_key: "com.b", seconds: 999999 }, { app_key: "", seconds: 5 }, { app_key: "com.c", seconds: -3 },
  ], stats: { unlocks: 4, hourly: Array(24).fill(10), opens: { "com.a": 3 } } } });
  assert.equal(up.status, 200);
  assert.equal(up.body.stored, 2);
  assert.equal(up.body.stats_stored, true);
  assert.equal(db.tables.usage_daily.find((r) => r.app_key === "com.b").seconds, 86400);
  // re-upload replaces, never duplicates
  await call("POST", "/device/usage", { auth: token, body: { day: today, items: [{ app_key: "com.a", seconds: 300 }] } });
  assert.equal(db.tables.usage_daily.filter((r) => r.app_key === "com.a").length, 1);
  db.tables.usage_limits = [{ device_id: deviceId, app_key: "com.a", app_label: "A", daily_minutes: 30 }];
  assert.equal((await call("GET", "/device/rules", { auth: token })).body.limits.length, 1);
  assert.equal((await call("POST", "/device/usage", { auth: owner, body: { day: today, items: [] } })).status, 403);
});

test("the day's facts ride along: goal, other devices, tasks, pauses, a quiet device", async () => {
  const owner = user("u1", "o@x"); user("u2", "p@x");
  const { deviceId, token } = await pair(owner), today = new Date().toISOString().slice(0, 10), from = Date.now() - 36e5, ask = async () => (await call("GET", `/device/rules?day=${today}&from=${from}`, { auth: token })).body.daily;
  assert.equal((await call("GET", "/device/rules", { auth: token })).body.daily, undefined);
  assert.deepEqual(await ask(), { goal: 0, others: 0, next: "", left: 0, done: 0, evening_on: true, evening_min: 1320, goal_on: true, pauses: [], remind: [], water: { on: false, of: 8, cups: 0, last: 0 }, quiet: [] });
  db.tables.devices.push({ id: "d-tab", owner_id: "u1", name: "Tab", last_seen_at: new Date(Date.now() - 60 * 36e5).toISOString() }, { id: "d-new", owner_id: "u1", name: "PC", last_seen_at: new Date().toISOString() }, { id: "d-x", owner_id: "u2", name: "X", last_seen_at: new Date(Date.now() - 60 * 36e5).toISOString() });
  db.tables.usage_daily = [{ device_id: "d-new", day: today, app_key: "a", seconds: 100 }, { device_id: deviceId, day: today, app_key: "a", seconds: 7 }, { device_id: "d-x", day: today, app_key: "a", seconds: 9 }, { device_id: "d-new", day: "2020-01-01", app_key: "a", seconds: 5 }];
  db.tables.usage_goals = [{ owner_id: "u1", minutes: 240, created_at: "2026-01-01" }, { owner_id: "u2", minutes: 1, created_at: "2027-01-01" }];
  db.tables.app_pauses = [{ owner_id: "u1", label: "Instagram", keys: ["ig"] }, { owner_id: "u2", label: "no", keys: ["x"] }];
  db.tables.tasks = [{ id: "1", owner_id: "u1", title: "b", done: false, sort: 0, created_at: "1" }, { id: "2", owner_id: "u1", title: "first", done: false, sort: -1, created_at: "2" }, { id: "3", owner_id: "u1", title: "c", done: true, done_at: new Date().toISOString(), created_at: "3" }, { id: "4", owner_id: "u2", title: "x", done: false, created_at: "0" }];
  const d = await ask(); assert.deepEqual([d.goal, d.others, d.next, d.left, d.done, d.pauses.map((x) => x.label), d.quiet.map((x) => x.name)], [240, 100, "first", 2, 1, ["Instagram"], ["Tab"]]);
});

test("tasks with a day and an hour, and water", async () => {
  const { token } = await pair(user("u1", "o@x")), d0 = new Date(), day = (n) => new Date(Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth(), d0.getUTCDate() + n)).toISOString().slice(0, 10), from = Date.parse(day(0));
  const mk = (id, due, min, more) => ({ id, owner_id: "u1", title: id, done: false, due, remind_min: min, created_at: id, ...more });
  db.tables.tasks = [mk("a", null, null), mk("b", day(0), 1439), mk("c", day(-1), null), mk("d", day(1), 60), mk("e", day(20), 60), mk("f", day(1), null)];
  db.tables.fit_water_logs = [{ owner_id: "u1", day: day(0), ml: 250, logged_at: "2026-12-23T10:00:00Z" }, { owner_id: "u1", day: day(0), ml: 250, logged_at: "2026-12-23T11:00:00Z" }]; db.tables.user_prefs = [{ owner_id: "u1", evening_on: true, evening_min: 1320, goal_on: true, water_on: true, water_cups: 10, created_at: "1" }];
  const d = (await call("GET", `/device/rules?day=${day(0)}&from=${from}`, { auth: token })).body.daily;
  assert.deepEqual([d.next, d.left], ["c", 3], "late first; tomorrow is not today's business"); assert.deepEqual(d.remind.map((x) => [x.id, (x.at - from) / 6e4]).filter((x) => x[0] === "d"), [["d", 1500]]); assert.ok(!d.remind.some((x) => x.id === "e"));
  assert.deepEqual([d.water.on, d.water.of, d.water.cups, d.water.last], [true, 10, 2, Date.parse("2026-12-23T11:00:00Z")]);
});

test("usage set back to zero: old numbers do not come back", async () => {
  const owner = user("u1", "o@x");
  const { deviceId, token } = await pair(owner);
  const since = Date.now(), today = new Date().toISOString().slice(0, 10), send = (more) => call("POST", "/device/usage", { auth: token, body: { day: today, items: [{ app_key: "com.a", seconds: 300 }], ...more } });
  assert.equal((await call("GET", "/device/rules", { auth: token })).body.usage_reset, undefined);
  db.tables.usage_resets = [{ device_id: deviceId, since }];
  assert.equal((await call("GET", "/device/rules", { auth: token })).body.usage_reset, since);
  assert.deepEqual([(await send()).body.ok, (await send()).body.stored], [true, 0]);
  assert.equal((await send({ usage_reset: since })).body.stored, 1);
  // An old app never says it was reset: the days after it are still welcome.
  db.tables.usage_resets = [{ device_id: deviceId, since: since - 30 * 36e5 }];
  assert.equal((await send()).body.stored, 1);
});

test("screen sharing and remote control are gone, and old apps are answered calmly", async () => {
  const owner = user("u1", "o@x");
  const { deviceId, token } = await pair(owner);
  for (const type of ["START_SCREEN_SHARE", "TAKE_SCREENSHOT", "REMOTE_INPUT"]) {
    assert.equal((await call("POST", "/commands", { auth: owner, body: { device_id: deviceId, type, payload: { kind: "click" } } })).status, 400);
  }
  assert.equal((await call("POST", "/device/screen-frame", { auth: token, body: { jpeg_base64: "x".repeat(200) } })).status, 410);
  const r = await call("POST", "/device/screen-consent", { auth: token, body: { granted: true } });
  assert.equal(r.status, 200);
  assert.equal((db.tables.screen_sessions ?? []).filter((x) => x.status === "active").length, 0);
});

test("lock partner: the owner cannot open apps or revoke the device until it ends", async () => {
  const owner = user("u1", "o@x");
  const { deviceId } = await pair(owner);
  const cmd = (type) => call("POST", "/commands", { auth: owner, body: { device_id: deviceId, type, payload: { package_name: "com.x" } } });
  assert.equal((await cmd("ALLOW_APP")).status, 201);
  db.tables.lock_partners = [{ owner_id: "u1", partner_id: "u2", name: "أحمد", ends_at: null }];
  assert.equal((await cmd("ALLOW_APP")).status, 423);
  assert.equal((await cmd("UNLOCK_APP")).status, 423);
  const tokenId = db.tables.device_tokens[0].id;
  assert.equal((await call("POST", `/device/tokens/${tokenId}/revoke`, { auth: owner })).status, 423);
  db.tables.lock_partners[0].ends_at = new Date(Date.now() + 3600e3).toISOString(); // cancelled, still inside 24 h
  assert.equal((await cmd("ALLOW_APP")).status, 423);
  db.tables.lock_partners[0].ends_at = new Date(Date.now() - 1000).toISOString();
  assert.equal((await cmd("ALLOW_APP")).status, 201);
});

test("the partner is never allowed to send commands", async () => {
  const owner = user("u1", "o@x"); const partner = user("u2", "p@x");
  const { deviceId } = await pair(owner);
  db.tables.lock_partners = [{ owner_id: "u1", partner_id: "u2", name: "", ends_at: null }];
  assert.equal((await call("POST", "/commands", { auth: partner, body: { device_id: deviceId, type: "LOCK_DEVICE" } })).status, 403);
});

test("rules sync: alarms for this platform, partner name, and a finished timed lock is dropped", async () => {
  const owner = user("u1", "o@x");
  const { deviceId, token } = await pair(owner);
  db.tables.alarms = [
    { id: "a1", owner_id: "u1", hour: 7, minute: 0, on_phone: true, on_pc: false },
    { id: "a2", owner_id: "u1", hour: 8, minute: 0, on_phone: false, on_pc: true },
    { id: "a3", owner_id: "u9", hour: 9, minute: 0, on_phone: true, on_pc: true }];
  db.tables.lock_partners = [{ owner_id: "u1", partner_id: "u2", name: "أحمد", ends_at: null }];
  const at = (ms) => new Date(Date.now() + ms).toISOString();
  db.tables.app_rules = [
    { id: "r1", device_id: deviceId, package_name: "a", action: "block", schedule: { until: at(-1000) }, created_at: at(0) },
    { id: "r2", device_id: deviceId, package_name: "b", action: "block", schedule: { until: at(60000) }, created_at: at(1) },
    { id: "r3", device_id: deviceId, package_name: "c", action: "block", schedule: { start: "22:00", end: "07:00" }, created_at: at(2) }];
  const r = await call("GET", "/device/rules", { auth: token });
  assert.deepEqual(r.body.rules.map((x) => x.id), ["r2", "r3"]);
  assert.deepEqual(r.body.alarms.map((x) => x.id), ["a1"]);
  assert.equal(r.body.partner.name, "أحمد");
});

test("a plain block or allow leaves timed rules alone", async () => {
  const owner = user("u1", "o@x");
  const { deviceId } = await pair(owner);
  db.tables.app_rules = [{ id: "night", device_id: deviceId, package_name: "com.x", action: "block", schedule: { start: "22:00", end: "07:00" }, created_at: "2026" }];
  for (const type of ["BLOCK_APP", "ALLOW_APP"]) {
    assert.equal((await call("POST", "/commands", { auth: owner, body: { device_id: deviceId, type, payload: { package_name: "com.x" } } })).status, 201);
    assert.equal(db.tables.app_rules.find((r) => r.id === "night").schedule.start, "22:00");
  }
  assert.equal(db.tables.app_rules.length, 1);
});

test("installed apps list is stored once per device, cleaned", async () => {
  const owner = user("u1", "o@x");
  const { deviceId, token } = await pair(owner);
  const r = await call("POST", "/device/apps", { auth: token, body: { apps: [{ key: "com.a", label: "A" }, { key: "com.a", label: "A2" }, { key: "" }, { key: "com.b" }] } });
  assert.equal(r.body.stored, 2);
  assert.deepEqual(db.tables.device_apps[0].apps, [{ key: "com.a", label: "A" }, { key: "com.b", label: "com.b" }]);
  assert.equal(db.tables.device_apps[0].device_id, deviceId);
  assert.equal((await call("POST", "/device/apps", { auth: owner, body: { apps: [] } })).status, 403);
});

test("linking the same machine again keeps its row and retires the old token", async () => {
  const owner = user("u1", "o@x");
  const link = async (hw) => {
    const s = await call("POST", "/pair/start", { body: { platform: "windows", device_info: { model: "PC", hw } } });
    const hdr = { "x-pair-secret": s.body.pair_secret };
    await call("POST", "/pair/claim", { auth: owner, body: { code: s.body.code, device_name: "اللابتوب" } });
    await call("POST", "/pair/approve", { headers: hdr, body: { pairing_id: s.body.pairing_id } });
    return (await call("GET", `/pair/status?pairing_id=${s.body.pairing_id}`, { headers: hdr })).body;
  };
  const a = await link("h1"); const b = await link("h1"); const c = await link("h2");
  assert.equal(a.device_id, b.device_id);
  assert.notEqual(a.device_id, c.device_id);
  assert.equal(db.tables.devices.length, 2);
  assert.equal((await call("GET", "/device/rules", { auth: a.token })).status, 401);
  assert.equal((await call("GET", "/device/rules", { auth: b.token })).status, 200);
  // another account linking the same machine gets its own row
  const other = user("u3", "z@x");
  const s = await call("POST", "/pair/start", { body: { platform: "windows", device_info: { model: "PC", hw: "h1" } } });
  const hdr = { "x-pair-secret": s.body.pair_secret };
  await call("POST", "/pair/claim", { auth: other, body: { code: s.body.code, device_name: "x" } });
  await call("POST", "/pair/approve", { headers: hdr, body: { pairing_id: s.body.pairing_id } });
  const d = (await call("GET", `/pair/status?pairing_id=${s.body.pairing_id}`, { headers: hdr })).body;
  assert.notEqual(d.device_id, a.device_id);
});

test("token revoke cuts the device off immediately", async () => {
  const owner = user("u1", "o@x");
  const { deviceId, token } = await pair(owner);
  const list = await call("GET", `/device/tokens?device_id=${deviceId}`, { auth: owner });
  assert.equal(list.body.tokens.length, 1);
  assert.equal((await call("POST", `/device/tokens/${list.body.tokens[0].id}/revoke`, { auth: owner })).status, 200);
  assert.equal((await call("POST", "/device/heartbeat", { auth: token })).status, 401);
  const created = await call("POST", "/device/tokens", { auth: owner, body: { device_id: deviceId } });
  assert.equal(created.status, 201);
  assert.equal((await call("POST", "/device/heartbeat", { auth: created.body.token })).status, 200);
});
