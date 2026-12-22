// In-memory stand-in for @supabase/supabase-js, just enough of the
// query-builder surface that command-engine uses. Lets the real
// index.ts run under Node for route-level tests.
import { randomUUID } from "node:crypto";

export const db = { tables: {}, users: {} };
export function resetDb() { db.tables = {}; db.users = {}; }
const T = (n) => (db.tables[n] ??= []);

const DEFAULTS = {
  commands: () => ({ attempts: 0, result: null, error: null, created_at: new Date().toISOString(), payload: {} }),
  devices: () => ({ status: "offline", last_seen_at: null, fcm_token: null, created_at: new Date().toISOString() }),
  pairing_codes: () => ({ status: "waiting", claimed_by: null, device_name: null, device_id: null, token_delivered_at: null, created_at: new Date().toISOString() }),
  device_tokens: () => ({ revoked_at: null, expires_at: null, last_used_at: null, created_at: new Date().toISOString() }),
  screen_sessions: () => ({ created_at: new Date().toISOString(), consent_granted_at: null }),
  pair_claim_attempts: () => ({ created_at: new Date().toISOString() }),
  app_rules: () => ({ created_at: new Date().toISOString(), schedule: null, mode: null }),
};
const UNIQUE = { pairing_codes: (r, rows) => ["waiting", "claimed"].includes(r.status) && rows.some((x) => x.code_hash === r.code_hash && ["waiting", "claimed"].includes(x.status)) };
const PK = { usage_daily: ["device_id", "day", "app_key"], usage_day_stats: ["device_id", "day"], screen_frames: ["device_id"], device_apps: ["device_id"] };

class Q {
  constructor(table) { this.t = table; this.f = []; this.op = "select"; this.cols = "*"; this.mode = "many"; this.ord = null; this.lim = null; this.opts = {}; this.ret = false; }
  select(cols = "*", opts = {}) { if (this.op === "select") { this.cols = cols; this.opts = opts; } else this.ret = true; return this; }
  insert(v) { this.op = "insert"; this.v = v; return this; }
  update(v) { this.op = "update"; this.v = v; return this; }
  upsert(v, o = {}) { this.op = "upsert"; this.v = v; this.uo = o; return this; }
  delete() { this.op = "delete"; return this; }
  eq(c, v) { this.f.push((r) => r[c] === v); return this; }
  neq(c, v) { this.f.push((r) => r[c] !== v); return this; }
  in(c, vs) { this.f.push((r) => vs.includes(r[c])); return this; }
  is(c, v) { this.f.push((r) => (r[c] ?? null) === v); return this; }
  not(c, op, v) { if (op === "is") this.f.push((r) => (r[c] ?? null) !== v); return this; }
  lt(c, v) { this.f.push((r) => r[c] != null && r[c] < v); return this; }
  gte(c, v) { this.f.push((r) => r[c] != null && r[c] >= v); return this; }
  order(c, o = {}) { this.ord = [c, o.ascending !== false]; return this; }
  limit(n) { this.lim = n; return this; }
  single() { this.mode = "single"; return this; }
  maybeSingle() { this.mode = "maybe"; return this; }
  then(res, rej) { try { res(this.run()); } catch (e) { rej(e); } }
  match(r) { return this.f.every((fn) => fn(r)); }
  out(rows) {
    if (this.ord) { const [c, asc] = this.ord; rows = [...rows].sort((a, b) => (a[c] > b[c] ? 1 : a[c] < b[c] ? -1 : 0) * (asc ? 1 : -1)); }
    if (this.lim != null) rows = rows.slice(0, this.lim);
    rows = rows.map((r) => ({ ...r }));
    if (this.mode === "single") return rows.length === 1 ? { data: rows[0], error: null } : { data: null, error: { message: `expected 1 row, got ${rows.length}` } };
    if (this.mode === "maybe") return rows.length > 1 ? { data: null, error: { message: "multiple rows" } } : { data: rows[0] ?? null, error: null };
    return { data: rows, error: null, count: rows.length };
  }
  run() {
    const rows = T(this.t);
    if (this.op === "select") {
      const m = rows.filter((r) => this.match(r));
      if (this.opts.head) return { data: null, error: null, count: m.length };
      return this.out(m);
    }
    if (this.op === "insert") {
      const list = Array.isArray(this.v) ? this.v : [this.v];
      const made = [];
      for (const v of list) {
        const r = { id: randomUUID(), ...(DEFAULTS[this.t]?.() ?? {}), ...v };
        if (UNIQUE[this.t]?.(r, rows)) return { data: null, error: { message: "duplicate key" } };
        rows.push(r); made.push(r);
      }
      return this.ret ? this.out(made) : { data: null, error: null };
    }
    if (this.op === "update") {
      const m = rows.filter((r) => this.match(r));
      m.forEach((r) => Object.assign(r, this.v));
      return this.ret ? this.out(m) : { data: null, error: null };
    }
    if (this.op === "upsert") {
      const list = Array.isArray(this.v) ? this.v : [this.v];
      const keys = PK[this.t] ?? ["id"];
      for (const v of list) {
        const hit = rows.find((r) => keys.every((k) => r[k] === v[k]));
        if (hit) Object.assign(hit, v); else rows.push({ ...v });
      }
      return { data: null, error: null };
    }
    if (this.op === "delete") {
      const keep = rows.filter((r) => !this.match(r));
      db.tables[this.t] = keep;
      return { data: null, error: null };
    }
  }
}

export function createClient() {
  return {
    from: (t) => new Q(t),
    rpc: async (name) => {
      if (name === "expire_stale_commands") {
        const now = new Date().toISOString();
        T("commands").forEach((c) => { if (["pending", "delivered", "executing"].includes(c.status) && c.expires_at < now) c.status = "expired"; });
      }
      return { data: null, error: null };
    },
    auth: {
      getUser: async (jwt) => {
        const u = Object.values(db.users).find((x) => x.jwt === jwt);
        return u ? { data: { user: { id: u.id, email: u.email } }, error: null } : { data: { user: null }, error: { message: "bad jwt" } };
      },
      admin: { getUserById: async (id) => ({ data: { user: db.users[id] ?? null }, error: null }) },
    },
  };
}
