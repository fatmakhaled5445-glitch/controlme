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

test("every command type the dashboard sends is accepted (incl. TAKE_SCREENSHOT)", async () => {
  const owner = user("u1", "o@x");
  const { deviceId } = await pair(owner);
  const app = { package_name: "com.example" };
  const sends = [
    ["PING", {}], ["LOCK_DEVICE", {}], ["PRESS_HOME", {}], ["PRESS_BACK", {}], ["TAKE_SCREENSHOT", {}],
    ["GET_INSTALLED_APPS", {}], ["GET_USAGE", {}], ["STOP_SCREEN_SHARE", {}],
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
  assert.equal((await call("GET", `/device/screen-frame?device_id=${deviceId}`, { auth: other })).status, 403);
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

test("screen share needs on-device consent; revoking deletes frames", async () => {
  const owner = user("u1", "o@x");
  const { deviceId, token } = await pair(owner);
  assert.equal((await call("POST", "/commands", { auth: owner, body: { device_id: deviceId, type: "START_SCREEN_SHARE" } })).status, 409);
  assert.equal((await call("POST", "/device/screen-frame", { auth: token, body: { jpeg_base64: "x".repeat(200) } })).status, 409);
  // the owner cannot grant consent on the device's behalf
  assert.equal((await call("POST", "/device/screen-consent", { auth: owner, body: { granted: true } })).status, 403);
  assert.equal((await call("POST", "/device/screen-consent", { auth: token, body: { granted: true } })).status, 200);
  assert.equal((await call("POST", "/commands", { auth: owner, body: { device_id: deviceId, type: "START_SCREEN_SHARE" } })).status, 201);
  assert.equal((await call("POST", "/device/screen-frame", { auth: token, body: { jpeg_base64: "x".repeat(200) } })).status, 200);
  const f = await call("GET", `/device/screen-frame?device_id=${deviceId}`, { auth: owner });
  assert.equal(f.body.sharing, true);
  assert.ok(f.body.jpeg_base64);
  await call("POST", "/device/screen-consent", { auth: token, body: { granted: false } });
  const g = await call("GET", `/device/screen-frame?device_id=${deviceId}`, { auth: owner });
  assert.equal(g.body.sharing, false);
  assert.equal(g.body.jpeg_base64, null);
});

test("remote input: needs a consented session with remote_input; owner can't self-grant", async () => {
  const owner = user("u1", "o@x");
  const { deviceId, token } = await pair(owner);
  const click = { device_id: deviceId, type: "REMOTE_INPUT", payload: { kind: "click", x: 0.5, y: 0.5 } };
  // no session at all -> refused
  assert.equal((await call("POST", "/commands", { auth: owner, body: click })).status, 409);
  // screen-share consent WITHOUT remote input -> input still refused
  assert.equal((await call("POST", "/device/screen-consent", { auth: token, body: { granted: true } })).status, 200);
  assert.equal((await call("POST", "/commands", { auth: owner, body: click })).status, 409);
  // the owner cannot raise remote-input consent on the device's behalf
  assert.equal((await call("POST", "/device/screen-consent", { auth: owner, body: { granted: true, remote_input: true } })).status, 403);
  // the device grants remote input -> now input is accepted
  assert.equal((await call("POST", "/device/screen-consent", { auth: token, body: { granted: true, remote_input: true } })).status, 200);
  // bad action shape is rejected
  assert.equal((await call("POST", "/commands", { auth: owner, body: { device_id: deviceId, type: "REMOTE_INPUT", payload: { kind: "nonsense" } } })).status, 400);
  // a valid click is queued
  assert.equal((await call("POST", "/commands", { auth: owner, body: click })).status, 201);
  // the owner sees remote_input is on
  const f = await call("GET", `/device/screen-frame?device_id=${deviceId}`, { auth: owner });
  assert.equal(f.body.remote_input, true);
  // revoking all consent cuts input off again
  await call("POST", "/device/screen-consent", { auth: token, body: { granted: false } });
  assert.equal((await call("POST", "/commands", { auth: owner, body: click })).status, 409);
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
