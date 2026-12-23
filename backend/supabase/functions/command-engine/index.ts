// ControlMe — command-engine Edge Function (Deno / Supabase)
// Routes:
//   POST /commands                 — controller issues a command
//   GET  /commands?device_id=...   — agent polls pending commands
//   POST /commands/:id/ack         — agent reports delivery / execution
//
// Auth: Supabase JWT in `Authorization: Bearer <token>`.
// Env (set in Supabase project secrets, never hardcoded):
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
//   (SUPABASE_ANON_KEY is not needed server-side.)

import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";

// ---------------------------------------------------------------------------
// Types & constants
// ---------------------------------------------------------------------------

type CommandStatus =
  | "pending"
  | "delivered"
  | "executing"
  | "success"
  | "failed"
  | "expired";

const TERMINAL: CommandStatus[] = ["success", "failed", "expired"];

const ALL_STATUSES: CommandStatus[] = [
  "pending",
  "delivered",
  "executing",
  "success",
  "failed",
  "expired",
];

// BEGIN ack-transition-logic (pure; extracted verbatim by the simulation harness)
// Ack semantics mirror the agents' outcome-store design (Windows
// CommandOutcomeStore, Android cmd_outcome prefs): the device stores its
// terminal outcome before acking and re-acks it until the ack lands, so
// this endpoint must never strand that re-ack:
// - Same-state acks are idempotent (a resumed agent re-acks "executing";
//   a re-acked terminal outcome whose first 200 response was lost).
// - A terminal success/failed/expired ack from the device is honoured
//   even when it arrives after expires_at: the device already refused
//   to execute past expiry, so rewriting its real outcome to "expired"
//   would falsify the audit trail and leave the agent re-acking forever.
// - Forward jumps are allowed (pending -> success): intermediate acks
//   can be lost to the network, and the terminal ack is authoritative.
// - Non-terminal progress acks (delivered/executing) after expiry close
//   the command as expired; backward moves are rejected.
const STATUS_RANK: Record<CommandStatus, number> = {
  pending: 0,
  delivered: 1,
  executing: 2,
  success: 3,
  failed: 3,
  expired: 3,
};

type AckDecision =
  | { kind: "apply"; next: CommandStatus }
  | { kind: "idempotent"; next: CommandStatus }
  | { kind: "reject"; reason: string };

function resolveAckTransition(
  current: CommandStatus,
  requested: CommandStatus,
  isExpired: boolean,
): AckDecision {
  if (TERMINAL.includes(current)) {
    return requested === current
      ? { kind: "idempotent", next: current }
      : { kind: "reject", reason: `Command is already terminal (${current})` };
  }
  if (TERMINAL.includes(requested)) return { kind: "apply", next: requested };
  if (isExpired) return { kind: "apply", next: "expired" };
  if (requested === current) return { kind: "idempotent", next: current };
  if (STATUS_RANK[requested] > STATUS_RANK[current]) {
    return { kind: "apply", next: requested };
  }
  return { kind: "reject", reason: `Invalid transition: ${current} -> ${requested}` };
}
// END ack-transition-logic

// Command types the engine accepts. Unknown types are rejected.
const COMMAND_TYPES = new Set([
  "LOCK_APP",
  "UNLOCK_APP",
  "BLOCK_APP",
  "ALLOW_APP",
  "TEMP_LOCK",
  "LOCK_DEVICE",
  "UNLOCK_DEVICE",
  "PRESS_HOME",
  "PRESS_BACK",
  "GET_INSTALLED_APPS",
  "GET_USAGE",
  "PING",
]);

// Payload keys required per command type. App commands identify the app
// as package_name (Android), app_id (Windows, per protocol.md) or
// executable (older Windows agent); any one of the three is accepted and
// normalised to all three below so every agent finds the key it reads.
const APP_ID_KEYS = ["package_name", "app_id", "executable"];
const REQUIRED_PAYLOAD: Record<string, string[]> = {
  LOCK_APP: [],
  UNLOCK_APP: [],
  BLOCK_APP: [],
  ALLOW_APP: [],
  TEMP_LOCK: ["duration_seconds"],
  GET_USAGE: [],
  GET_INSTALLED_APPS: [],
  LOCK_DEVICE: [],
  UNLOCK_DEVICE: [],
  PRESS_HOME: [],
  PRESS_BACK: [],
  PING: [],
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function serviceClient(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("Missing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY");
  return createClient(url, key);
}

/** Verify the caller's JWT and return their user id, or null. */
async function authenticate(req: Request, client: SupabaseClient): Promise<string | null> {
  const token = req.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const { data, error } = await client.auth.getUser(token);
  if (error || !data.user) return null;
  return data.user.id;
}

// ---------------------------------------------------------------------------
// Device-token authentication (Option B)
// ---------------------------------------------------------------------------
//
// A managed device never holds the owner's credentials. It holds one
// per-device token (`cm_live_…`, shown once in the Dashboard); only its
// SHA-256 hash is stored (device_tokens). The token authorises exactly
// this device's poll/ack/heartbeat/rules/FCM-token routes — never
// issuing commands — and revoking it in the Dashboard cuts the device
// off immediately.

// BEGIN device-auth-logic (extracted verbatim by the node test harness)
const DEVICE_TOKEN_PREFIX = "cm_live_";

function decideDeviceAuth(
  row: { revoked_at: string | null; expires_at: string | null } | null,
  nowMs: number,
): { ok: boolean; reason: string } {
  if (!row) return { ok: false, reason: "unknown-token" };
  if (row.revoked_at) return { ok: false, reason: "revoked" };
  if (row.expires_at && new Date(row.expires_at).getTime() <= nowMs) {
    return { ok: false, reason: "expired" };
  }
  return { ok: true, reason: "ready" };
}

function shouldTouchLastUsed(lastUsedAt: string | null, nowMs: number): boolean {
  if (!lastUsedAt) return true;
  return nowMs - new Date(lastUsedAt).getTime() > 60_000;
}
// END device-auth-logic

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

interface DeviceAuth {
  deviceId: string;
  tokenId: string;
}

async function authenticateDevice(
  req: Request,
  client: SupabaseClient,
): Promise<DeviceAuth | null> {
  const token = req.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
  if (!token || !token.startsWith(DEVICE_TOKEN_PREFIX)) return null;
  const hash = await sha256Hex(token);
  const { data: row } = await client
    .from("device_tokens")
    .select("id, device_id, revoked_at, expires_at, last_used_at")
    .eq("token_hash", hash)
    .single();
  const decision = decideDeviceAuth(row ?? null, Date.now());
  if (!decision.ok || !row) return null;
  if (shouldTouchLastUsed(row.last_used_at as string | null, Date.now())) {
    await client
      .from("device_tokens")
      .update({ last_used_at: new Date().toISOString() })
      .eq("id", row.id);
  }
  return { deviceId: row.device_id as string, tokenId: row.id as string };
}

async function logActivity(
  client: SupabaseClient,
  row: {
    user_id: string | null;
    device_id: string | null;
    command_id?: string | null;
    action: string;
    details?: Record<string, unknown>;
  },
): Promise<void> {
  await client.from("activity_logs").insert({
    user_id: row.user_id,
    device_id: row.device_id,
    command_id: row.command_id ?? null,
    action: row.action,
    details: row.details ?? {},
  });
}

// ---------------------------------------------------------------------------
// FCM wake-up push (best-effort; polling remains the fallback)
// ---------------------------------------------------------------------------
//
// After a command is queued for an Android device, wake the agent with
// an FCM data message so it polls immediately instead of waiting for
// its next cycle. The push carries no command payload — the agent
// always fetches commands from Supabase after waking (FcmService).
//
// Requires the FCM_SERVICE_ACCOUNT_JSON secret (the Firebase service
// account JSON, set by the project owner in Supabase Edge Function
// secrets — never in an app). Without the secret, or without a device
// fcm_token, the wake is skipped and reported as such; a failed push
// never fails command creation, and never counts as delivery.

// BEGIN fcm-wake-logic (extracted verbatim by the node test harness)
type FcmWakeResult = "sent" | "skipped" | "failed";

function decideFcmWake(
  platform: string,
  fcmToken: string | null,
  hasServiceAccount: boolean,
): { send: boolean; reason: string } {
  if (platform !== "android") return { send: false, reason: "not-android" };
  if (!fcmToken) return { send: false, reason: "no-device-token" };
  if (!hasServiceAccount) return { send: false, reason: "no-service-account-secret" };
  return { send: true, reason: "ready" };
}

function buildFcmMessage(fcmToken: string, commandId: string) {
  return {
    message: {
      token: fcmToken,
      // Data-only, high priority: wakes the app without showing a
      // notification. FcmService checks data.type === "command".
      data: { type: "command", command_id: commandId },
      android: { priority: "high" },
    },
  };
}
// END fcm-wake-logic

let fcmTokenCache: { token: string; expiresAt: number } | null = null;

function base64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function fcmAccessToken(serviceAccountJson: string): Promise<string | null> {
  if (fcmTokenCache && fcmTokenCache.expiresAt > Date.now() + 60_000) {
    return fcmTokenCache.token;
  }
  try {
    const sa = JSON.parse(serviceAccountJson) as {
      client_email: string;
      private_key: string;
      project_id: string;
    };
    const now = Math.floor(Date.now() / 1000);
    const header = base64Url(new TextEncoder().encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
    const claims = base64Url(new TextEncoder().encode(JSON.stringify({
      iss: sa.client_email,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    })));
    const pem = sa.private_key.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "");
    const keyBytes = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
    const key = await crypto.subtle.importKey(
      "pkcs8", keyBytes, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"],
    );
    const signature = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${header}.${claims}`),
    );
    const jwt = `${header}.${claims}.${base64Url(new Uint8Array(signature))}`;
    const resp = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: jwt,
      }),
    });
    if (!resp.ok) return null;
    const data = await resp.json() as { access_token?: string; expires_in?: number };
    if (!data.access_token) return null;
    fcmTokenCache = {
      token: data.access_token,
      expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
    };
    return data.access_token;
  } catch {
    return null;
  }
}

async function sendFcmWake(
  client: SupabaseClient,
  deviceId: string,
  platform: string,
  commandId: string,
): Promise<FcmWakeResult> {
  try {
    const serviceAccountJson = Deno.env.get("FCM_SERVICE_ACCOUNT_JSON") ?? null;
    // Separate best-effort read: if the fcm_token column has not been
    // applied live yet, this errors and the wake is simply skipped —
    // command creation must never break on the wake-up path.
    const { data: row } = await client
      .from("devices")
      .select("fcm_token")
      .eq("id", deviceId)
      .single();
    const fcmToken = (row?.fcm_token as string | null) ?? null;
    const decision = decideFcmWake(platform, fcmToken, !!serviceAccountJson);
    if (!decision.send) return "skipped";
    const accessToken = await fcmAccessToken(serviceAccountJson!);
    if (!accessToken) return "failed";
    const projectId = (JSON.parse(serviceAccountJson!) as { project_id: string }).project_id;
    const resp = await fetch(
      `https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(buildFcmMessage(fcmToken!, commandId)),
      },
    );
    return resp.ok ? "sent" : "failed";
  } catch {
    return "failed";
  }
}

/**
 * Persist a BLOCK_APP / ALLOW_APP as an app_rules row (the protocol
 * promises BLOCK_APP "creates/updates an app_rules row"). The app is
 * keyed by the device platform's column: app_id on Windows,
 * package_name on Android. app_rules has no unique constraint on
 * (device, app), so duplicates are collapsed here: BLOCK keeps one
 * row set to action='block' with no schedule (always active; timed
 * blocks are created as rules directly, or via TEMP_LOCK), ALLOW
 * deletes the block/lock rows. Returns the surviving (BLOCK) or
 * first removed (ALLOW) rule id, or an error string.
 */
async function applyRuleCommand(
  client: SupabaseClient,
  deviceId: string,
  platform: string,
  appId: string,
  type: "BLOCK_APP" | "ALLOW_APP",
  userId: string,
): Promise<{ ruleId: string | null } | { error: string }> {
  const column = platform === "windows" ? "app_id" : "package_name";
  const { data: rows, error: selErr } = await client
    .from("app_rules")
    .select("id, action, schedule")
    .eq("device_id", deviceId)
    .eq(column, appId)
    .order("created_at", { ascending: true });
  if (selErr) return { error: `Failed to read app rules: ${selErr.message}` };
  // Timed rules (every night, study hours…) belong to someone's schedule:
  // a plain block/allow must not erase them.
  const existing = (rows ?? []).filter((r) => r.schedule == null);

  if (type === "ALLOW_APP") {
    const blocking = existing.filter((r) => r.action === "block" || r.action === "lock");
    if (blocking.length === 0) return { ruleId: null };
    const { error } = await client
      .from("app_rules")
      .delete()
      .in("id", blocking.map((r) => r.id));
    if (error) return { error: `Failed to remove block rule: ${error.message}` };
    return { ruleId: blocking[0].id as string };
  }

  // BLOCK_APP
  if (existing.length > 0) {
    const keep = existing[0];
    const { error } = await client
      .from("app_rules")
      .update({ action: "block", schedule: null })
      .eq("id", keep.id);
    if (error) return { error: `Failed to update block rule: ${error.message}` };
    const dupes = existing.slice(1).map((r) => r.id);
    if (dupes.length > 0) {
      const { error: delErr } = await client.from("app_rules").delete().in("id", dupes);
      if (delErr) return { error: `Failed to collapse duplicate rules: ${delErr.message}` };
    }
    return { ruleId: keep.id as string };
  }

  const { data: inserted, error } = await client
    .from("app_rules")
    .insert({
      device_id: deviceId,
      [column]: appId,
      action: "block",
      schedule: null,
      created_by: userId,
    })
    .select("id")
    .single();
  if (error || !inserted) {
    return { error: `Failed to create block rule: ${error?.message ?? "no row returned"}` };
  }
  return { ruleId: inserted.id as string };
}

// ---------------------------------------------------------------------------
// Route: POST /commands — issue a command
// ---------------------------------------------------------------------------

async function createCommand(
  req: Request,
  client: SupabaseClient,
  userId: string,
): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json(400, { error: "Invalid JSON body" });
  }

  const deviceId = body.device_id as string | undefined;
  const type = body.type as string | undefined;
  const rawPayload = body.payload ?? {};
  // Agents parse payload as a JSON object; a string/array/number would
  // crash or confuse them, so refuse it here.
  if (typeof rawPayload !== "object" || rawPayload === null || Array.isArray(rawPayload)) {
    return json(400, { error: "payload must be a JSON object" });
  }
  const payload = rawPayload as Record<string, unknown>;
  const expiresInSeconds = Number(body.expires_in_seconds ?? 300);

  if (!deviceId || !type) {
    return json(400, { error: "device_id and type are required" });
  }
  if (!COMMAND_TYPES.has(type)) {
    return json(400, { error: `Unknown command type: ${type}` });
  }
  const missing = (REQUIRED_PAYLOAD[type] ?? []).filter((k) => payload[k] == null);
  const needsAppId = ["LOCK_APP", "UNLOCK_APP", "BLOCK_APP", "ALLOW_APP", "TEMP_LOCK"]
    .includes(type);
  const appId = APP_ID_KEYS.map((k) => payload[k]).find(
    (v) => typeof v === "string" && v.length > 0,
  ) as string | undefined;
  if (needsAppId && !appId) {
    missing.push(`one of ${APP_ID_KEYS.join("/")}`);
  }
  if (missing.length > 0) {
    return json(400, { error: `Missing payload fields: ${missing.join(", ")}` });
  }
  if (type === "TEMP_LOCK") {
    const d = Number(payload.duration_seconds);
    if (!Number.isFinite(d) || d < 1 || d > 30 * 24 * 3600) {
      return json(400, {
        error: "duration_seconds must be between 1 and 2592000 (30 days)",
      });
    }
    payload.duration_seconds = Math.floor(d);
  }
  if (needsAppId && appId) {
    for (const k of APP_ID_KEYS) payload[k] ??= appId;
  }
  if (!Number.isFinite(expiresInSeconds) || expiresInSeconds < 10 || expiresInSeconds > 3600) {
    return json(400, { error: "expires_in_seconds must be between 10 and 3600" });
  }

  // 1. Device must exist.
  const { data: device, error: deviceErr } = await client
    .from("devices")
    .select("id, owner_id, platform")
    .eq("id", deviceId)
    .single();
  if (deviceErr || !device) return json(404, { error: "Device not found" });

  // 2. Only the owner. While another person holds the lock, the owner may
  //    not send anything that opens an app.
  if (device.owner_id !== userId) {
    return json(403, { error: "Not permitted to issue this command for this device" });
  }
  if ((type === "UNLOCK_APP" || type === "ALLOW_APP") && await lockHeld(client, userId)) {
    return json(423, { error: "Locked by your partner", reason: "locked" });
  }

  // 4. BLOCK_APP / ALLOW_APP are persistent policy, not just device
  //    commands: the app_rules row is written here, at issue time, so
  //    the agent's next rule sync agrees with the command instead of
  //    silently wiping a device-local block one poll cycle later
  //    (the pre-2026-12-13 behaviour: BLOCK_APP acked success, then
  //    the app reopened). LOCK_APP / UNLOCK_APP stay device-local
  //    command locks and deliberately write no rule. If the rule
  //    write fails, refuse the command rather than queue a success
  //    that would not persist.
  if ((type === "BLOCK_APP" || type === "ALLOW_APP") && appId) {
    const ruleResult = await applyRuleCommand(
      client, deviceId, device.platform as string, appId, type, userId,
    );
    if ("error" in ruleResult) return json(500, { error: ruleResult.error });
    if (ruleResult.ruleId) payload.rule_id = ruleResult.ruleId;
  }

  const expiresAt = new Date(Date.now() + expiresInSeconds * 1000).toISOString();
  // Best effort housekeeping so old commands for dead devices do not
  // stay "pending" forever when pg_cron is not set up.
  try { await client.rpc("expire_stale_commands"); } catch { /* ignore */ }
  const { data: command, error } = await client
    .from("commands")
    .insert({
      device_id: deviceId,
      issued_by: userId, // server-set: never trust a client-supplied issued_by
      type,
      payload,
      status: "pending",
      expires_at: expiresAt,
    })
    .select()
    .single();
  if (error || !command) {
    return json(500, { error: "Failed to create command", detail: error?.message });
  }

  await logActivity(client, {
    user_id: userId,
    device_id: deviceId,
    command_id: command.id,
    action: "command.issued",
    details: { type },
  });

  // Wake the agent: Realtime (commands insert) plus, on Android, a
  // best-effort FCM data push. Polling remains the fallback, and the
  // wake result is reported for honesty — "sent" means the push left
  // FCM, never that the command was delivered or executed.
  const fcm = await sendFcmWake(
    client, deviceId, device.platform as string, command.id as string,
  );
  return json(201, { command, fcm });
}

// ---------------------------------------------------------------------------
// Route: GET /commands?device_id=... — agent polling (fallback / catch-up)
// ---------------------------------------------------------------------------

async function listCommands(
  req: Request,
  client: SupabaseClient,
  auth: { userId: string } | { device: DeviceAuth },
): Promise<Response> {
  const url = new URL(req.url);
  let deviceId = url.searchParams.get("device_id");

  if ("device" in auth) {
    // Device token: the token itself names the device. A mismatching
    // device_id in the query is refused, never silently honoured.
    if (deviceId && deviceId !== auth.device.deviceId) {
      return json(403, { error: "Device token does not match device_id" });
    }
    deviceId = auth.device.deviceId;
  }
  if (!deviceId) return json(400, { error: "device_id query param is required" });

  const { data: device } = await client
    .from("devices")
    .select("id, owner_id")
    .eq("id", deviceId)
    .single();
  if (!device) return json(404, { error: "Device not found" });

  if ("userId" in auth) {
    // User JWT: the owner.
    const permitted = device.owner_id === auth.userId;
    if (!permitted) return json(403, { error: "Not permitted for this device" });
  }

  // Agents poll every actionable status, not just pending: a command
  // left delivered/executing by a stopped run must be resumed, so
  // `status=pending,delivered,executing` is accepted alongside a
  // single status.
  const statusParam = url.searchParams.get("status") ?? "pending";
  const statuses = statusParam.split(",").map((s) => s.trim()).filter(Boolean);
  const invalid = statuses.filter(
    (s) => !ALL_STATUSES.includes(s as CommandStatus),
  );
  if (statuses.length === 0 || invalid.length > 0) {
    return json(400, { error: `Invalid status: ${statusParam}` });
  }
  const { data, error } = await client
    .from("commands")
    .select("*")
    .eq("device_id", deviceId)
    .in("status", statuses)
    .order("created_at", { ascending: true })
    .limit(50);
  if (error) return json(500, { error: error.message });
  return json(200, { commands: data ?? [] });
}

// ---------------------------------------------------------------------------
// Route: POST /commands/:id/cancel — owner cancels a command the device
// has NOT picked up yet
//
// Only `pending` commands can be cancelled. Once a device has acked
// "delivered" it may already be executing, so cancelling would be a lie.
// A cancelled command is stored as status `expired` with the marker
// error below (no enum migration needed); the dashboard shows it as
// "cancelled". There is a small race: a device that polled the command
// a moment before the cancel may still run it. If it then acks the real
// outcome, ackCommand records that truthfully (see RAN_AFTER_CANCEL)
// instead of hiding it.
// ---------------------------------------------------------------------------

const CANCELLED_MARK = "CANCELLED_BY_CONTROLLER";

async function cancelCommand(
  client: SupabaseClient,
  userId: string,
  commandId: string,
): Promise<Response> {
  const { data: command } = await client
    .from("commands")
    .select("id, device_id, type, status")
    .eq("id", commandId)
    .maybeSingle();
  if (!command) return json(404, { error: "Command not found" });

  const { data: device } = await client
    .from("devices")
    .select("owner_id")
    .eq("id", command.device_id)
    .maybeSingle();
  if (!device || device.owner_id !== userId) {
    return json(403, { error: "Only the device owner may cancel this command" });
  }
  if (command.status !== "pending") {
    return json(409, {
      error: "Only commands the device has not received yet can be cancelled",
      status: command.status,
    });
  }

  // Conditional update: succeeds only if it is still pending right now.
  const { data: updated } = await client
    .from("commands")
    .update({
      status: "expired",
      error: CANCELLED_MARK,
      updated_at: new Date().toISOString(),
    })
    .eq("id", commandId)
    .eq("status", "pending")
    .select()
    .maybeSingle();
  if (!updated) {
    return json(409, { error: "The command changed state before it could be cancelled" });
  }

  await logActivity(client, {
    user_id: userId,
    device_id: command.device_id,
    command_id: commandId,
    action: "command.cancelled",
    details: { type: command.type },
  });
  return json(200, { command: updated });
}

// ---------------------------------------------------------------------------
// Route: POST /commands/:id/ack — agent acknowledges a command
// ---------------------------------------------------------------------------

async function ackCommand(
  req: Request,
  client: SupabaseClient,
  auth: { userId: string } | { device: DeviceAuth },
  commandId: string,
): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json(400, { error: "Invalid JSON body" });
  }

  const status = body.status as CommandStatus | undefined;
  const result = (body.result ?? null) as Record<string, unknown> | null;
  const errorMsg = (body.error as string | undefined) ?? null;

  if (!status || !ALL_STATUSES.includes(status)) {
    return json(400, { error: `Invalid status: ${String(status)}` });
  }

  const { data: command, error } = await client
    .from("commands")
    .select("*")
    .eq("id", commandId)
    .single();
  if (error || !command) return json(404, { error: "Command not found" });

  // Only the device owner (user JWT) or the device itself (its token)
  // may ack a command for that device.
  const { data: device } = await client
    .from("devices")
    .select("owner_id")
    .eq("id", command.device_id)
    .single();
  if (!device) return json(404, { error: "Device not found" });
  if ("device" in auth) {
    if (command.device_id !== auth.device.deviceId) {
      return json(403, { error: "Device token does not match this command's device" });
    }
  } else if (device.owner_id !== auth.userId) {
    return json(403, { error: "Only the device owner may ack this command" });
  }
  const actorUserId = "userId" in auth ? auth.userId : (device.owner_id as string);

  const current = command.status as CommandStatus;
  const expired = Boolean(
    command.expires_at && new Date(command.expires_at) < new Date(),
  );
  // A command the controller cancelled while the device was already
  // fetching it: if the device reports it really ran (success/failed),
  // record that truth rather than rejecting the ack (which would also
  // make the agent retry forever).
  const ranAfterCancel = "device" in auth &&
    current === "expired" && command.error === CANCELLED_MARK &&
    (status === "success" || status === "failed");
  const decision: AckDecision = ranAfterCancel
    ? { kind: "apply", next: status }
    : resolveAckTransition(current, status, expired);
  if (decision.kind === "reject") {
    return json(409, { error: decision.reason });
  }
  if (decision.kind === "idempotent") {
    // The ack already landed (or the agent resumed mid-flight): confirm
    // without touching the row, so the agent can drop its stored outcome.
    return json(200, { command });
  }
  const next: CommandStatus = decision.next;

  const patch: Record<string, unknown> = {
    status: next,
    attempts: (command.attempts ?? 0) + 1,
    updated_at: new Date().toISOString(),
  };
  if (next === "delivered") patch.delivered_at = new Date().toISOString();
  if (next === "executing") patch.executed_at = new Date().toISOString();
  if (result !== null) patch.result = result;
  if (errorMsg) patch.error = errorMsg;
  if (ranAfterCancel) {
    patch.error = errorMsg ? `${errorMsg} (RAN_AFTER_CANCEL)` : "RAN_AFTER_CANCEL";
  }

  const { data: updated, error: updateErr } = await client
    .from("commands")
    .update(patch)
    .eq("id", commandId)
    .select()
    .single();
  if (updateErr || !updated) {
    return json(500, { error: "Failed to update command", detail: updateErr?.message });
  }

  await logActivity(client, {
    user_id: actorUserId,
    device_id: command.device_id,
    command_id: commandId,
    action: `command.${next}`,
    details: { type: command.type, ...(errorMsg ? { error: errorMsg } : {}) },
  });

  return json(200, { command: updated });
}

// ---------------------------------------------------------------------------
// Device routes (device token only) + token management (owner only)
// ---------------------------------------------------------------------------

/** Is another person holding the lock for this owner right now? */
async function lockHeld(client: SupabaseClient, ownerId: string): Promise<boolean> {
  const { data } = await client
    .from("lock_partners").select("ends_at").eq("owner_id", ownerId).maybeSingle();
  return !!data && (!data.ends_at || new Date(data.ends_at as string).getTime() > Date.now());
}

async function deviceHeartbeat(
  req: Request,
  client: SupabaseClient,
  device: DeviceAuth,
): Promise<Response> {
  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch { /* empty body is fine */ }
  const patch: Record<string, unknown> = {
    status: "online",
    last_seen_at: new Date().toISOString(),
  };
  if (typeof body.agent_version === "string" && body.agent_version) {
    patch.agent_version = body.agent_version;
  }
  const { data, error } = await client
    .from("devices")
    .update(patch)
    .eq("id", device.deviceId)
    .select("id")
    .single();
  if (error || !data) return json(500, { error: "Heartbeat failed", detail: error?.message });
  return json(200, { ok: true });
}

/** A rule "for an hour" carries schedule.until; drop it once passed, so
 *  even older apps that do not know the field open the app on time. */
function isRuleOver(schedule: unknown, nowMs: number): boolean {
  const until = (schedule as { until?: unknown } | null)?.until;
  if (typeof until !== "string") return false;
  const t = Date.parse(until);
  return Number.isFinite(t) && t <= nowMs;
}

/** When this device's usage was last set back to zero (ms), or 0. */
async function usageReset(client: SupabaseClient, deviceId: string): Promise<number> {
  const { data } = await client.from("usage_resets").select("since").eq("device_id", deviceId).maybeSingle();
  return Number(data?.since) || 0;
}

/** What a device needs to remind by itself during the day. */
async function daily(client: SupabaseClient, owner: string, deviceId: string, day: string, from: number) {
  const [goals, prefs, pauses, open, done, devs, water] = await Promise.all([
    client.from("usage_goals").select("minutes, created_at").eq("owner_id", owner),
    client.from("user_prefs").select("evening_on, evening_min, goal_on, water_on, water_cups, created_at").eq("owner_id", owner),
    client.from("app_pauses").select("label, keys").eq("owner_id", owner),
    client.from("tasks").select("id, title, sort, due, remind_min, created_at").eq("owner_id", owner).eq("done", false).limit(500),
    client.from("tasks").select("id").eq("owner_id", owner).eq("done", true).gte("done_at", new Date(from).toISOString()).limit(500),
    client.from("devices").select("id, name, last_seen_at").eq("owner_id", owner),
    client.from("fit_water_logs").select("ml, logged_at").eq("owner_id", owner).eq("day", day),
  ]);
  if ([goals, prefs, pauses, open, done, devs, water].some((r) => r.error)) return null;
  const last = <T extends { created_at: string }>(l: T[] | null) => [...(l ?? [])].sort((a, b) => a.created_at < b.created_at ? 1 : -1)[0];
  const others = (devs.data ?? []).filter((d) => d.id !== deviceId), ids = others.map((d) => d.id as string);
  const used = ids.length ? await client.from("usage_daily").select("seconds").in("device_id", ids).eq("day", day) : { data: [], error: null };
  if (used.error) return null;
  // Same order as the screens: pinned, late, by the hour, then as written.
  const late = (x: { due?: string | null }) => x.due && x.due < day ? 0 : 1, all = open.data ?? [];
  const tasks = all.filter((x) => !x.due || x.due <= day).sort((a, b) => ((a.sort ?? 0) - (b.sort ?? 0)) || (late(a) - late(b)) || ((a.remind_min ?? 1441) - (b.remind_min ?? 1441)) || (a.created_at < b.created_at ? -1 : 1));
  // Hours are the device's own: `from` is its midnight.
  const remind = all.filter((x) => x.due && x.remind_min != null).map((x) => ({ id: x.id, title: x.title, at: from + Math.round((Date.parse(x.due) - Date.parse(day)) / 864e5) * 864e5 + x.remind_min * 6e4 }))
    .filter((x) => x.at > Date.now() - 18e5 && x.at < Date.now() + 7 * 864e5).sort((a, b) => a.at - b.at).slice(0, 50);
  const drunk = water.data ?? [];
  const p = last(prefs.data as { created_at: string; evening_on: boolean; evening_min: number; goal_on: boolean; water_on: boolean; water_cups: number }[] | null), now = Date.now();
  return {
    goal: (last(goals.data as { created_at: string; minutes: number }[] | null))?.minutes ?? 0,
    others: (used.data ?? []).reduce((a: number, x) => a + Number(x.seconds), 0),
    next: tasks[0]?.title ?? "", left: tasks.length, done: (done.data ?? []).length,
    evening_on: p?.evening_on ?? true, evening_min: p?.evening_min ?? 1320, goal_on: p?.goal_on ?? true,
    pauses: pauses.data ?? [], remind,
    water: { on: p?.water_on ?? false, of: p?.water_cups ?? 8, cups: Math.round(drunk.reduce((a: number, x) => a + Number(x.ml), 0) / 250), last: Math.max(0, ...drunk.map((x) => Date.parse(x.logged_at) || 0)) },
    // Silent for two days, but not simply given up on.
    quiet: others.filter((d) => d.last_seen_at && now - Date.parse(d.last_seen_at) > 48 * 36e5 && now - Date.parse(d.last_seen_at) < 14 * 864e5)
      .map((d) => ({ id: d.id, name: d.name, seen: d.last_seen_at })),
  };
}

async function deviceRules(
  client: SupabaseClient,
  device: DeviceAuth,
  query: URLSearchParams,
): Promise<Response> {
  const { data: dev } = await client
    .from("devices").select("owner_id, platform").eq("id", device.deviceId).maybeSingle();
  if (!dev) return json(404, { error: "Device not found" });
  // A cancelled partner's 24 hours may have run out: open what they locked.
  try { await client.rpc("settle_lock_partner", { p_owner: dev.owner_id }); } catch { /* next time */ }
  const { data, error } = await client
    .from("app_rules")
    .select("*")
    .eq("device_id", device.deviceId)
    .order("created_at", { ascending: true });
  if (error) return json(500, { error: error.message });
  const rules = (data ?? []).filter((r) => !isRuleOver(r.schedule, Date.now()));
  // Extras older agents ignore. A failed read leaves the key out, and the
  // agent then keeps what it had instead of clearing it.
  const out: Record<string, unknown> = { rules, device_id: device.deviceId };
  const lim = await client
    .from("usage_limits")
    .select("app_key, app_label, daily_minutes")
    .eq("device_id", device.deviceId);
  if (!lim.error) out.limits = lim.data ?? [];
  const al = await client
    .from("alarms").select("*").eq("owner_id", dev.owner_id)
    .eq(dev.platform === "windows" ? "on_pc" : "on_phone", true);
  if (!al.error) out.alarms = al.data ?? [];
  const lp = await client
    .from("lock_partners").select("name, ends_at").eq("owner_id", dev.owner_id).maybeSingle();
  if (!lp.error) out.partner = lp.data ?? null;
  const reset = await usageReset(client, device.deviceId);
  if (reset) out.usage_reset = reset;
  const day = query.get("day") ?? "", from = Number(query.get("from"));
  if (/^\d{4}-\d{2}-\d{2}$/.test(day) && Math.abs(Date.now() - from) < 3 * 864e5) {
    try { const d = await daily(client, dev.owner_id, device.deviceId, day, from); if (d) out.daily = d; } catch { /* next time */ }
  }
  return json(200, out);
}

// ---------------------------------------------------------------------------
// Route: POST /device/apps — installed programs (names only), so the person
// who locks can pick from a list. Body: { apps: [{ key, label }] }
// ---------------------------------------------------------------------------

async function deviceApps(
  req: Request,
  client: SupabaseClient,
  device: DeviceAuth,
): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json(400, { error: "Invalid JSON body" });
  }
  const seen = new Set<string>();
  const apps: { key: string; label: string }[] = [];
  for (const a of (Array.isArray(body.apps) ? body.apps : []).slice(0, 500) as Record<string, unknown>[]) {
    const key = typeof a?.key === "string" ? a.key.trim().slice(0, 200) : "";
    if (!key || seen.has(key)) continue;
    seen.add(key);
    apps.push({ key, label: typeof a.label === "string" && a.label.trim() ? a.label.trim().slice(0, 120) : key });
  }
  const { error } = await client.from("device_apps").upsert(
    { device_id: device.deviceId, apps, updated_at: new Date().toISOString() },
    { onConflict: "device_id" },
  );
  if (error) return json(500, { error: "Apps upload failed", detail: error.message });
  return json(200, { ok: true, stored: apps.length });
}

// ---------------------------------------------------------------------------
// Route: POST /device/usage — the device uploads its OWN screen time for a
// day (replaces that day's rows for the apps sent). Device token only.
// Body: { day: "YYYY-MM-DD", items: [{ app_key, app_label?, seconds }] }
// ---------------------------------------------------------------------------

async function deviceUsageUpload(
  req: Request,
  client: SupabaseClient,
  device: DeviceAuth,
): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json(400, { error: "Invalid JSON body" });
  }
  const day = String(body.day ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return json(400, { error: "day must be YYYY-MM-DD" });
  // Reject days far from now (clock errors) — allow yesterday..tomorrow+.
  const dayMs = Date.parse(day + "T00:00:00Z");
  if (!Number.isFinite(dayMs) || Math.abs(dayMs - Date.now()) > 3 * 86_400_000) {
    return json(400, { error: "day is out of range" });
  }
  // Set back to zero, and the device has not heard yet: its numbers are old.
  const reset = await usageReset(client, device.deviceId);
  // A day that began after it holds nothing old: take it, so an app from
  // before 3.1.1, which never says it was reset, is not refused forever.
  // Three hours ahead of UTC covers where the app is used.
  const resetDay = new Date(reset + 3 * 3_600_000).toISOString().slice(0, 10);
  if (reset && day <= resetDay && Number(body.usage_reset) !== reset) return json(200, { ok: true, stored: 0, stats_stored: false });
  const items = Array.isArray(body.items) ? body.items : [];
  if (items.length > 300) return json(400, { error: "Too many items (max 300)" });
  const rows: Record<string, unknown>[] = [];
  for (const it of items as Record<string, unknown>[]) {
    const key = typeof it?.app_key === "string" ? it.app_key.trim().slice(0, 200) : "";
    const secs = Math.floor(Number(it?.seconds));
    if (!key || !Number.isFinite(secs) || secs < 0) continue;
    rows.push({
      device_id: device.deviceId,
      day,
      app_key: key,
      app_label: typeof it.app_label === "string" ? it.app_label.slice(0, 120) : null,
      seconds: Math.min(secs, 86_400),
      updated_at: new Date().toISOString(),
    });
  }
  if (rows.length > 0) {
    const { error } = await client
      .from("usage_daily")
      .upsert(rows, { onConflict: "device_id,day,app_key" });
    if (error) return json(500, { error: "Usage upload failed", detail: error.message });
  }
  // Optional per-day details (counts/seconds only). Validated and
  // clamped; a failure here must not fail the main upload.
  let statsStored = false;
  const st = body.stats as Record<string, unknown> | undefined;
  if (st && typeof st === "object") {
    const num = (v: unknown, max: number) => {
      const n = Math.floor(Number(v));
      return Number.isFinite(n) && n >= 0 ? Math.min(n, max) : 0;
    };
    const countMap = (v: unknown) => {
      const out: Record<string, number> = {};
      if (v && typeof v === "object" && !Array.isArray(v)) {
        for (const [k, c] of Object.entries(v as Record<string, unknown>).slice(0, 100)) {
          const key = k.trim().slice(0, 200);
          if (key) out[key] = num(c, 100_000);
        }
      }
      return out;
    };
    const hourly = Array.isArray(st.hourly) && st.hourly.length === 24
      ? (st.hourly as unknown[]).map((x) => num(x, 3600))
      : null;
    const ts = (v: unknown) => {
      const n = Number(v);
      return Number.isFinite(n) && n > 0 ? new Date(n).toISOString() : null;
    };
    const { error: stErr } = await client.from("usage_day_stats").upsert({
      device_id: device.deviceId,
      day,
      unlocks: num(st.unlocks, 100_000),
      screen_ons: num(st.screen_ons, 100_000),
      first_use: ts(st.first_use_ms),
      last_use: ts(st.last_use_ms),
      hourly,
      opens: countMap(st.opens),
      blocked: countMap(st.blocked),
      updated_at: new Date().toISOString(),
    }, { onConflict: "device_id,day" });
    statsStored = !stErr;
  }
  // Retention: keep 90 days (best effort).
  const cutoff = new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10);
  try {
    await client.from("usage_daily").delete()
      .eq("device_id", device.deviceId).lt("day", cutoff);
    await client.from("usage_day_stats").delete()
      .eq("device_id", device.deviceId).lt("day", cutoff);
  } catch { /* ignore */ }
  return json(200, { ok: true, stored: rows.length, stats_stored: statsStored });
}

async function deviceFcmToken(
  req: Request,
  client: SupabaseClient,
  device: DeviceAuth,
): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json(400, { error: "Invalid JSON body" });
  }
  const fcmToken = body.fcm_token as string | undefined;
  if (!fcmToken) return json(400, { error: "fcm_token is required" });
  const { data, error } = await client
    .from("devices")
    .update({ fcm_token: fcmToken })
    .eq("id", device.deviceId)
    .select("id")
    .single();
  if (error || !data) return json(500, { error: "FCM token update failed", detail: error?.message });
  return json(200, { ok: true });
}

// Screen sharing was removed. Apps older than 3.0 still report their old
// switch here; answer "ok" so they stop asking, and store nothing.
async function screenConsentGone(client: SupabaseClient, device: DeviceAuth): Promise<Response> {
  await client.from("screen_sessions")
    .update({ status: "ended", ended_at: new Date().toISOString() })
    .eq("device_id", device.deviceId).eq("status", "active");
  return json(200, { ok: true, removed: true });
}

async function requireOwnedDevice(
  client: SupabaseClient,
  userId: string,
  deviceId: string,
): Promise<{ owner_id: string } | null> {
  const { data } = await client
    .from("devices")
    .select("owner_id")
    .eq("id", deviceId)
    .single();
  if (!data || data.owner_id !== userId) return null;
  return data as { owner_id: string };
}

async function createDeviceToken(
  req: Request,
  client: SupabaseClient,
  userId: string,
): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json(400, { error: "Invalid JSON body" });
  }
  const deviceId = body.device_id as string | undefined;
  if (!deviceId) return json(400, { error: "device_id is required" });
  if (!(await requireOwnedDevice(client, userId, deviceId))) {
    return json(403, { error: "Only the device owner may create tokens" });
  }
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const token = DEVICE_TOKEN_PREFIX + base64Url(raw);
  const tokenHash = await sha256Hex(token);
  const { data, error } = await client
    .from("device_tokens")
    .insert({
      device_id: deviceId,
      token_hash: tokenHash,
      label: (body.label as string | undefined) ?? null,
      created_by: userId,
    })
    .select("id, created_at")
    .single();
  if (error || !data) {
    return json(500, { error: "Failed to create token", detail: error?.message });
  }
  // The plaintext token is returned exactly once; only its hash is stored.
  return json(201, { token, token_id: data.id, created_at: data.created_at });
}

async function listDeviceTokens(
  req: Request,
  client: SupabaseClient,
  userId: string,
): Promise<Response> {
  const url = new URL(req.url);
  const deviceId = url.searchParams.get("device_id");
  if (!deviceId) return json(400, { error: "device_id query param is required" });
  if (!(await requireOwnedDevice(client, userId, deviceId))) {
    return json(403, { error: "Only the device owner may list tokens" });
  }
  const { data, error } = await client
    .from("device_tokens")
    .select("id, label, created_at, last_used_at, expires_at, revoked_at")
    .eq("device_id", deviceId)
    .order("created_at", { ascending: false });
  if (error) return json(500, { error: error.message });
  return json(200, { tokens: data ?? [] });
}

async function revokeDeviceToken(
  client: SupabaseClient,
  userId: string,
  tokenId: string,
): Promise<Response> {
  const { data: row } = await client
    .from("device_tokens")
    .select("id, device_id, revoked_at")
    .eq("id", tokenId)
    .single();
  if (!row) return json(404, { error: "Token not found" });
  if (!(await requireOwnedDevice(client, userId, row.device_id as string))) {
    return json(403, { error: "Only the device owner may revoke tokens" });
  }
  if (await lockHeld(client, userId)) {
    return json(423, { error: "Locked by your partner", reason: "locked" });
  }
  if (!row.revoked_at) {
    const { error } = await client
      .from("device_tokens")
      .update({ revoked_at: new Date().toISOString() })
      .eq("id", tokenId);
    if (error) return json(500, { error: error.message });
  }
  return json(200, { ok: true });
}

// ---------------------------------------------------------------------------
// Pairing: link a device with a 6-digit code + on-device approval
// ---------------------------------------------------------------------------
//
// Flow: the device calls POST /pair/start (no account) and shows the
// returned 6-digit code (and a QR of it). The controller claims the
// code in the Dashboard (POST /pair/claim, owner JWT, rate-limited).
// The device polls GET /pair/status with its pair secret; when claimed
// it shows "account X wants to link this device" and only an explicit
// POST /pair/approve on the device completes pairing. The next status
// poll then delivers the device token exactly once (the pairing row is
// deleted right after). Codes expire after 10 minutes and are deleted
// on expiry, rejection, or delivery. The old manual token endpoints
// stay available (Dashboard "advanced" area).

// BEGIN pairing-logic (extracted verbatim by the node test harness)
const PAIR_CODE_TTL_MS = 10 * 60_000;
const PAIR_MAX_FAILED_CLAIMS = 5;
const PAIR_CLAIM_WINDOW_MS = 10 * 60_000;

function isPairExpired(expiresAt: string, nowMs: number): boolean {
  return new Date(expiresAt).getTime() <= nowMs;
}

function decideClaim(
  row: { status: string; expires_at: string } | null,
  nowMs: number,
): { ok: boolean; reason: string } {
  if (!row) return { ok: false, reason: "unknown-code" };
  if (isPairExpired(row.expires_at, nowMs)) return { ok: false, reason: "expired" };
  if (row.status === "claimed") return { ok: false, reason: "already-claimed" };
  if (row.status !== "waiting") return { ok: false, reason: "not-waiting" };
  return { ok: true, reason: "ready" };
}

function decideApprove(
  row: { status: string; expires_at: string } | null,
  nowMs: number,
): { ok: boolean; reason: string } {
  if (!row) return { ok: false, reason: "unknown-pairing" };
  if (isPairExpired(row.expires_at, nowMs)) return { ok: false, reason: "expired" };
  if (row.status !== "claimed") return { ok: false, reason: "not-claimed" };
  return { ok: true, reason: "ready" };
}

function decideDeliverToken(
  row: { status: string; token_delivered_at: string | null } | null,
): boolean {
  return !!row && row.status === "approved" && !row.token_delivered_at;
}

function isClaimRateLimited(failedAttemptsInWindow: number): boolean {
  return failedAttemptsInWindow >= PAIR_MAX_FAILED_CLAIMS;
}

function isValidPairCode(code: unknown): boolean {
  return typeof code === "string" && /^[0-9]{6}$/.test(code);
}
// END pairing-logic

function randomPairCode(): string {
  const n = crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000;
  return String(n).padStart(6, "0");
}

async function cleanupPairings(client: SupabaseClient): Promise<void> {
  await client
    .from("pairing_codes")
    .delete()
    .lt("expires_at", new Date().toISOString())
    .in("status", ["waiting", "claimed", "rejected", "expired"]);
}

async function pairStart(req: Request, client: SupabaseClient): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json(400, { error: "Invalid JSON body" });
  }
  const platform = body.platform as string | undefined;
  if (platform !== "android" && platform !== "windows") {
    return json(400, { error: "platform must be android or windows" });
  }
  const deviceInfo = (body.device_info as Record<string, unknown> | undefined) ?? {};
  await cleanupPairings(client);
  const pairSecret = "cm_pair_" + base64Url(crypto.getRandomValues(new Uint8Array(24)));
  const pairSecretHash = await sha256Hex(pairSecret);
  const expiresAt = new Date(Date.now() + PAIR_CODE_TTL_MS).toISOString();
  // Retry on the (rare) active-code collision.
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = randomPairCode();
    const codeHash = await sha256Hex(code);
    const { data, error } = await client
      .from("pairing_codes")
      .insert({
        code_hash: codeHash,
        pair_secret_hash: pairSecretHash,
        platform,
        device_info: deviceInfo,
        expires_at: expiresAt,
      })
      .select("id")
      .single();
    if (!error && data) {
      return json(201, {
        pairing_id: data.id,
        code,
        pair_secret: pairSecret,
        expires_at: expiresAt,
      });
    }
  }
  return json(500, { error: "Could not allocate a pairing code" });
}

async function pairClaim(req: Request, client: SupabaseClient, userId: string): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json(400, { error: "Invalid JSON body" });
  }
  const code = body.code;
  const deviceName = (body.device_name as string | undefined)?.trim();
  if (!isValidPairCode(code)) return json(400, { error: "code must be 6 digits" });
  if (!deviceName) return json(400, { error: "device_name is required" });

  const since = new Date(Date.now() - PAIR_CLAIM_WINDOW_MS).toISOString();
  const { count } = await client
    .from("pair_claim_attempts")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("success", false)
    .gte("created_at", since);
  if (isClaimRateLimited(count ?? 0)) {
    return json(429, { error: "Too many failed attempts — wait a few minutes and try again" });
  }

  await cleanupPairings(client);
  const codeHash = await sha256Hex(code as string);
  const { data: row } = await client
    .from("pairing_codes")
    .select("id, status, expires_at, platform, device_info")
    .eq("code_hash", codeHash)
    .in("status", ["waiting", "claimed"])
    .maybeSingle();
  const decision = decideClaim(row ?? null, Date.now());
  await client.from("pair_claim_attempts").insert({ user_id: userId, success: decision.ok });
  if (!decision.ok || !row) {
    return json(404, { error: "Code not found or no longer valid", reason: decision.reason });
  }
  const { error } = await client
    .from("pairing_codes")
    .update({ status: "claimed", claimed_by: userId, device_name: deviceName })
    .eq("id", row.id)
    .eq("status", "waiting");
  if (error) return json(500, { error: error.message });
  return json(200, {
    pairing_id: row.id,
    platform: row.platform,
    device_info: row.device_info,
    status: "claimed",
  });
}

interface PairingRow {
  id: string;
  status: string;
  expires_at: string;
  platform: string;
  device_info: Record<string, unknown>;
  claimed_by: string | null;
  device_name: string | null;
  device_id: string | null;
  token_delivered_at: string | null;
}

async function authenticatePairing(
  req: Request,
  client: SupabaseClient,
): Promise<PairingRow | null> {
  const secret = req.headers.get("x-pair-secret") ?? "";
  if (!secret.startsWith("cm_pair_")) return null;
  const url = new URL(req.url);
  let pairingId = url.searchParams.get("pairing_id") ?? "";
  if (!pairingId && req.method === "POST") {
    try {
      const body = await req.clone().json();
      pairingId = (body.pairing_id as string | undefined) ?? "";
    } catch { /* handled by caller */ }
  }
  if (!pairingId) return null;
  const { data: row } = await client
    .from("pairing_codes")
    .select("id, status, expires_at, platform, device_info, claimed_by, device_name, device_id, token_delivered_at, pair_secret_hash")
    .eq("id", pairingId)
    .maybeSingle();
  if (!row) return null;
  if ((await sha256Hex(secret)) !== row.pair_secret_hash) return null;
  return row as unknown as PairingRow;
}

async function pairStatus(req: Request, client: SupabaseClient): Promise<Response> {
  const row = await authenticatePairing(req, client);
  // Expired codes are cleaned up, so a device still holding one finds no
  // row: tell it "expired" so it shows a fresh code instead of a dead one.
  if (!row) {
    const pairingId = new URL(req.url).searchParams.get("pairing_id") ?? "";
    const hasSecret = (req.headers.get("x-pair-secret") ?? "").startsWith("cm_pair_");
    if (hasSecret && /^[0-9a-f-]{36}$/i.test(pairingId)) {
      const { data: still } = await client
        .from("pairing_codes").select("id").eq("id", pairingId).maybeSingle();
      if (!still) return json(200, { status: "expired" });
    }
    return json(401, { error: "Missing or invalid pair secret" });
  }
  if (isPairExpired(row.expires_at, Date.now()) && row.status !== "approved") {
    await client.from("pairing_codes").delete().eq("id", row.id);
    return json(200, { status: "expired" });
  }
  if (row.status === "waiting") return json(200, { status: "waiting" });
  if (row.status === "rejected") return json(200, { status: "rejected" });
  if (row.status === "claimed") {
    let controllerEmail: string | null = null;
    if (row.claimed_by) {
      const { data } = await client.auth.admin.getUserById(row.claimed_by);
      controllerEmail = data?.user?.email ?? null;
    }
    return json(200, {
      status: "claimed",
      controller_email: controllerEmail,
      device_name: row.device_name,
    });
  }
  // approved: deliver the device token exactly once.
  if (!decideDeliverToken(row)) {
    return json(200, { status: "approved", delivered: true, device_id: row.device_id });
  }
  // The same machine linked again keeps its row, so its history, rules and
  // locks stay with it instead of a second copy appearing in the list.
  const text = (v: unknown) => (typeof v === "string" && v ? v.slice(0, 200) : null);
  const hw = text(row.device_info?.hw);
  const model = text(row.device_info?.model);
  const facts = { model, os_version: text(row.device_info?.os_version), ...(hw ? { hw } : {}) };
  let known: { id: string } | null = null;
  if (hw) {
    const { data: same } = await client.from("devices").select("id, hw, model, created_at")
      .eq("owner_id", row.claimed_by).eq("platform", row.platform)
      .order("created_at", { ascending: false });
    const list = same ?? [];
    known = (list.find((d) => d.hw === hw) ??
      list.find((d) => !d.hw && model && d.model === model) ?? null) as { id: string } | null;
  }
  const { data: device, error: devErr } = known
    ? await client.from("devices").update(facts).eq("id", known.id).select("id").single()
    : await client.from("devices").insert({
      owner_id: row.claimed_by,
      platform: row.platform,
      name: row.device_name ?? "جهاز جديد",
      ...facts,
      status: "offline",
    }).select("id").single();
  if (devErr || !device) return json(500, { error: "Failed to create device", detail: devErr?.message });
  const token = DEVICE_TOKEN_PREFIX + base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const { data: tokRow, error: tokErr } = await client
    .from("device_tokens")
    .insert({
      device_id: device.id,
      token_hash: await sha256Hex(token),
      label: "pairing",
      created_by: row.claimed_by,
    })
    .select("id")
    .single();
  if (tokErr || !tokRow) return json(500, { error: "Failed to create token", detail: tokErr?.message });
  // Claim the one-time delivery slot; if another poll beat us, revoke ours.
  const { data: claimed } = await client
    .from("pairing_codes")
    .update({ token_delivered_at: new Date().toISOString(), device_id: device.id })
    .eq("id", row.id)
    .is("token_delivered_at", null)
    .select("id");
  if (!claimed || claimed.length === 0) {
    await client.from("device_tokens").update({ revoked_at: new Date().toISOString() }).eq("id", tokRow.id);
    return json(200, { status: "approved", delivered: true, device_id: row.device_id });
  }
  if (known) {
    // The old copy of the app on this machine must not keep acting as it.
    await client.from("device_tokens").update({ revoked_at: new Date().toISOString() })
      .eq("device_id", device.id).neq("id", tokRow.id).is("revoked_at", null);
  }
  await logActivity(client, {
    user_id: row.claimed_by,
    device_id: device.id as string,
    action: "device_paired",
    details: { platform: row.platform },
  });
  // The code has served its purpose; delete the pairing row.
  await client.from("pairing_codes").delete().eq("id", row.id);
  return json(200, { status: "approved", delivered: true, device_id: device.id, token });
}

async function pairApprove(req: Request, client: SupabaseClient): Promise<Response> {
  const row = await authenticatePairing(req, client);
  if (!row) return json(401, { error: "Missing or invalid pair secret" });
  const decision = decideApprove(row, Date.now());
  if (!decision.ok) return json(409, { error: "Pairing is not awaiting approval", reason: decision.reason });
  const { error } = await client
    .from("pairing_codes")
    .update({ status: "approved" })
    .eq("id", row.id)
    .eq("status", "claimed");
  if (error) return json(500, { error: error.message });
  return json(200, { ok: true, status: "approved" });
}

async function pairReject(req: Request, client: SupabaseClient): Promise<Response> {
  const row = await authenticatePairing(req, client);
  if (!row) return json(401, { error: "Missing or invalid pair secret" });
  await client.from("pairing_codes").delete().eq("id", row.id);
  return json(200, { ok: true, status: "rejected" });
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  let client: SupabaseClient;
  try {
    client = serviceClient();
  } catch (e) {
    return json(500, { error: (e as Error).message });
  }

  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, ""); // strip trailing slash
  // Function is deployed as `command-engine`; Supabase serves it under
  // /functions/v1/command-engine[/...]. Normalise both forms.
  const segments = path.split("/").filter(Boolean);
  const tail = segments[segments.length - 1] === "command-engine"
    ? []
    : segments.slice(segments.indexOf("command-engine") + 1);

  try {
    // Pairing routes: start/status/approve/reject authenticate with the
    // device-held pair secret (or nothing, for start); claim needs the
    // controller's JWT.
    if (tail[0] === "pair" && tail.length === 2) {
      if (tail[1] === "start" && req.method === "POST") return await pairStart(req, client);
      if (tail[1] === "status" && req.method === "GET") return await pairStatus(req, client);
      if (tail[1] === "approve" && req.method === "POST") return await pairApprove(req, client);
      if (tail[1] === "reject" && req.method === "POST") return await pairReject(req, client);
      if (tail[1] === "claim" && req.method === "POST") {
        const claimUser = await authenticate(req, client);
        if (!claimUser) return json(401, { error: "Owner sign-in required" });
        return await pairClaim(req, client, claimUser);
      }
    }

    const userId = await authenticate(req, client);
    const deviceAuth = userId ? null : await authenticateDevice(req, client);
    if (!userId && !deviceAuth) {
      return json(401, { error: "Missing or invalid Authorization token" });
    }
    const auth = userId ? { userId } : { device: deviceAuth! };
    if (req.method === "POST" && tail.length === 1 && tail[0] === "commands") {
      if (!userId) return json(403, { error: "Device tokens cannot issue commands" });
      return await createCommand(req, client, userId);
    }
    if (req.method === "GET" && tail.length === 1 && tail[0] === "commands") {
      return await listCommands(req, client, auth);
    }
    if (
      req.method === "POST" &&
      tail.length === 3 &&
      tail[0] === "commands" &&
      tail[2] === "ack"
    ) {
      return await ackCommand(req, client, auth, tail[1]);
    }
    if (
      req.method === "POST" &&
      tail.length === 3 &&
      tail[0] === "commands" &&
      tail[2] === "cancel"
    ) {
      if (!userId) return json(403, { error: "Owner sign-in required" });
      return await cancelCommand(client, userId, tail[1]);
    }
    if (tail[0] === "device" && tail[1] === "heartbeat" && req.method === "POST") {
      if (!deviceAuth) return json(403, { error: "Device token required" });
      return await deviceHeartbeat(req, client, deviceAuth);
    }
    if (tail[0] === "device" && tail[1] === "usage" && req.method === "POST") {
      if (!deviceAuth) return json(403, { error: "Device token required" });
      return await deviceUsageUpload(req, client, deviceAuth);
    }
    if (tail[0] === "device" && tail[1] === "rules" && req.method === "GET") {
      if (!deviceAuth) return json(403, { error: "Device token required" });
      return await deviceRules(client, deviceAuth, url.searchParams);
    }
    if (tail[0] === "device" && tail[1] === "fcm-token" && req.method === "POST") {
      if (!deviceAuth) return json(403, { error: "Device token required" });
      return await deviceFcmToken(req, client, deviceAuth);
    }
    if (tail[0] === "device" && tail[1] === "apps" && req.method === "POST") {
      if (!deviceAuth) return json(403, { error: "Device token required" });
      return await deviceApps(req, client, deviceAuth);
    }
    if (tail[0] === "device" && tail[1] === "screen-consent" && req.method === "POST") {
      if (!deviceAuth) return json(403, { error: "Device token required" });
      return await screenConsentGone(client, deviceAuth);
    }
    if (tail[0] === "device" && tail[1] === "screen-frame") {
      return json(410, { error: "Screen sharing was removed" });
    }
    if (tail[0] === "device" && tail[1] === "tokens" && tail.length === 2) {
      if (!userId) return json(403, { error: "Owner sign-in required" });
      if (req.method === "POST") return await createDeviceToken(req, client, userId);
      if (req.method === "GET") return await listDeviceTokens(req, client, userId);
    }
    if (
      tail[0] === "device" && tail[1] === "tokens" && tail.length === 4 &&
      tail[3] === "revoke" && req.method === "POST"
    ) {
      if (!userId) return json(403, { error: "Owner sign-in required" });
      return await revokeDeviceToken(client, userId, tail[2]);
    }
    return json(404, {
      error: "Unknown route",
      routes: [
        "POST /commands",
        "GET /commands?device_id=...",
        "POST /commands/:id/ack",
        "POST /commands/:id/cancel",
        "POST /device/heartbeat",
        "POST /device/usage",
        "GET /device/rules",
        "POST /device/fcm-token",
        "POST /device/apps",
        "POST /device/tokens",
        "GET /device/tokens?device_id=...",
        "POST /device/tokens/:id/revoke",
        "POST /pair/start",
        "POST /pair/claim",
        "GET /pair/status?pairing_id=...",
        "POST /pair/approve",
        "POST /pair/reject",
      ],
    });
  } catch (e) {
    console.error(e);
    return json(500, { error: "Internal error", detail: (e as Error).message });
  }
});
