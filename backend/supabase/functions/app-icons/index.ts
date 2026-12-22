// ControlMe — app-icons Edge Function (Deno / Supabase)
//
// One route: POST  — a managed device uploads small PNG icons for the apps
// it reports usage for, so the dashboard and the Windows analytics can show
// the real icon instead of a coloured letter. Icons are cosmetic: a picture
// per app, nothing else.
//
// This is deliberately a SEPARATE function from command-engine so the core
// control engine is never touched by a cosmetic feature. It reuses the same
// per-device token auth (device_tokens table, SHA-256 hash) and writes with
// the service role into app_icons, deriving device_id from the token.
//
// Auth: per-device token in `Authorization: Bearer cm_live_…`.
// Body: { icons: [{ app_key: string, png: string (base64 PNG) }] }
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (project secrets).

import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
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

const DEVICE_TOKEN_PREFIX = "cm_live_";

function decideDeviceAuth(
  row: { revoked_at: string | null; expires_at: string | null } | null,
  nowMs: number,
): boolean {
  if (!row) return false;
  if (row.revoked_at) return false;
  if (row.expires_at && new Date(row.expires_at).getTime() <= nowMs) return false;
  return true;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function authenticateDevice(req: Request, client: SupabaseClient): Promise<string | null> {
  const token = req.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
  if (!token || !token.startsWith(DEVICE_TOKEN_PREFIX)) return null;
  const hash = await sha256Hex(token);
  const { data: row } = await client
    .from("device_tokens")
    .select("device_id, revoked_at, expires_at")
    .eq("token_hash", hash)
    .single();
  if (!decideDeviceAuth(row ?? null, Date.now()) || !row) return null;
  return row.device_id as string;
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json(405, { error: "Method not allowed" });

  let client: SupabaseClient;
  try {
    client = serviceClient();
  } catch (e) {
    return json(500, { error: String((e as Error).message) });
  }

  const deviceId = await authenticateDevice(req, client);
  if (!deviceId) return json(401, { error: "Unauthorized device" });

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json(400, { error: "Invalid JSON body" });
  }

  const icons = Array.isArray(body.icons) ? body.icons : [];
  if (icons.length > 300) return json(400, { error: "Too many icons (max 300)" });

  const rows: Record<string, unknown>[] = [];
  for (const it of icons as Record<string, unknown>[]) {
    const key = typeof it?.app_key === "string" ? it.app_key.trim().slice(0, 200) : "";
    const png = typeof it?.png === "string" ? it.png.trim() : "";
    // base64 only, and small (~45 KB of base64 ≈ a 96px PNG).
    if (!key || !png || png.length > 60_000 || !/^[A-Za-z0-9+/=]+$/.test(png)) continue;
    rows.push({ device_id: deviceId, app_key: key, png, updated_at: new Date().toISOString() });
  }

  if (rows.length === 0) return json(200, { ok: true, stored: 0 });

  const { error } = await client.from("app_icons").upsert(rows, { onConflict: "device_id,app_key" });
  if (error) return json(500, { error: "Icon upload failed", detail: error.message });
  return json(200, { ok: true, stored: rows.length });
});
