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
  "GET_INSTALLED_APPS",
  "GET_USAGE",
  "START_SCREEN_SHARE",
  "STOP_SCREEN_SHARE",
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
  START_SCREEN_SHARE: [],
  STOP_SCREEN_SHARE: [],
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
    .select("id, action")
    .eq("device_id", deviceId)
    .eq(column, appId)
    .order("created_at", { ascending: true });
  if (selErr) return { error: `Failed to read app rules: ${selErr.message}` };
  const existing = rows ?? [];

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
  const payload = (body.payload ?? {}) as Record<string, unknown>;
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

  // 2. Caller must be the owner, or an approved controller link that
  //    explicitly grants this command type.
  let permitted = device.owner_id === userId;
  if (!permitted) {
    const { data: link } = await client
      .from("device_links")
      .select("permissions")
      .eq("device_id", deviceId)
      .eq("user_id", userId)
      .eq("status", "approved")
      .single();
    const permissions = (link?.permissions ?? []) as string[];
    permitted = permissions.includes(type);
  }
  if (!permitted) {
    return json(403, { error: "Not permitted to issue this command for this device" });
  }

  // 3. Screen-share commands additionally require an approved session
  //    record; the agent only starts sharing after on-device consent.
  //    (The session itself is created/consented via the screen_sessions
  //    table; here we just refuse to queue a start without one.)
  if (type === "START_SCREEN_SHARE") {
    const { data: session } = await client
      .from("screen_sessions")
      .select("id")
      .eq("device_id", deviceId)
      .eq("status", "active")
      .not("consent_granted_at", "is", null)
      .order("created_at", { ascending: false })
      .limit(1)
      .single();
    if (!session) {
      return json(409, {
        error: "No active consented screen-share session for this device",
      });
    }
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

  // The agent is notified via Supabase Realtime (commands table insert)
  // and, on Android, via an FCM data message (sent by a separate trigger /
  // function — this function intentionally sends no push itself).
  return json(201, { command });
}

// ---------------------------------------------------------------------------
// Route: GET /commands?device_id=... — agent polling (fallback / catch-up)
// ---------------------------------------------------------------------------

async function listCommands(
  req: Request,
  client: SupabaseClient,
  userId: string,
): Promise<Response> {
  const url = new URL(req.url);
  const deviceId = url.searchParams.get("device_id");
  if (!deviceId) return json(400, { error: "device_id query param is required" });

  // The agent authenticates as the device owner (or a device credential
  // mapped to the owner). Only the owner or an approved link holder may poll.
  const { data: device } = await client
    .from("devices")
    .select("id, owner_id")
    .eq("id", deviceId)
    .single();
  if (!device) return json(404, { error: "Device not found" });

  let permitted = device.owner_id === userId;
  if (!permitted) {
    const { count } = await client
      .from("device_links")
      .select("id", { count: "exact", head: true })
      .eq("device_id", deviceId)
      .eq("user_id", userId)
      .eq("status", "approved");
    permitted = (count ?? 0) > 0;
  }
  if (!permitted) return json(403, { error: "Not permitted for this device" });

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
// Route: POST /commands/:id/ack — agent acknowledges a command
// ---------------------------------------------------------------------------

async function ackCommand(
  req: Request,
  client: SupabaseClient,
  userId: string,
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

  // Only the device owner (the agent) may ack a command for that device.
  const { data: device } = await client
    .from("devices")
    .select("owner_id")
    .eq("id", command.device_id)
    .single();
  if (!device || device.owner_id !== userId) {
    return json(403, { error: "Only the device owner may ack this command" });
  }

  const current = command.status as CommandStatus;
  const expired = Boolean(
    command.expires_at && new Date(command.expires_at) < new Date(),
  );
  const decision = resolveAckTransition(current, status, expired);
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
    user_id: userId,
    device_id: command.device_id,
    command_id: commandId,
    action: `command.${next}`,
    details: { type: command.type, ...(errorMsg ? { error: errorMsg } : {}) },
  });

  return json(200, { command: updated });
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

  const userId = await authenticate(req, client);
  if (!userId) return json(401, { error: "Missing or invalid Authorization token" });

  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, ""); // strip trailing slash
  // Function is deployed as `command-engine`; Supabase serves it under
  // /functions/v1/command-engine[/...]. Normalise both forms.
  const segments = path.split("/").filter(Boolean);
  const tail = segments[segments.length - 1] === "command-engine"
    ? []
    : segments.slice(segments.indexOf("command-engine") + 1);

  try {
    if (req.method === "POST" && tail.length === 1 && tail[0] === "commands") {
      return await createCommand(req, client, userId);
    }
    if (req.method === "GET" && tail.length === 1 && tail[0] === "commands") {
      return await listCommands(req, client, userId);
    }
    if (
      req.method === "POST" &&
      tail.length === 3 &&
      tail[0] === "commands" &&
      tail[2] === "ack"
    ) {
      return await ackCommand(req, client, userId, tail[1]);
    }
    return json(404, {
      error: "Unknown route",
      routes: [
        "POST /commands",
        "GET /commands?device_id=...",
        "POST /commands/:id/ack",
      ],
    });
  } catch (e) {
    console.error(e);
    return json(500, { error: "Internal error", detail: (e as Error).message });
  }
});
