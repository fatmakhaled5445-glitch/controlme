// A pretend Supabase for testing the built apps on a real phone/PC image: the
// REAL command-engine code over an in-memory database. No real account.
// node --import ../engine/register.mjs mock-server.mjs
import http from "node:http"; import { randomUUID } from "node:crypto";
import { db } from "../engine/fake-supabase.mjs";
let engine; globalThis.Deno = { env: { get: (k) => ({ SUPABASE_URL: "http://x", SUPABASE_SERVICE_ROLE_KEY: "svc" })[k] }, serve: (h) => { engine = h; } };
await import("../../backend/supabase/functions/command-engine/index.ts");
db.users.u1 = { id: "u1", email: "test@example.com", jwt: "jwt-u1" };
// A real server has its own clock: this one goes on when the PC's is moved.
const zero = Date.now() - performance.now(), date = () => ({ Date: new Date(zero + performance.now()).toUTCString() });
const T = (n) => (db.tables[n] ??= []);
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization,apikey,content-type,prefer,x-pair-secret", "Access-Control-Allow-Methods": "*" };
http.createServer(async (q, r) => {
  const chunks = []; for await (const c of q) chunks.push(c); const raw = Buffer.concat(chunks).toString(), u = new URL(q.url, "http://localhost:8787"), p = u.pathname;
  const send = (s, b) => { r.writeHead(s, { ...cors, ...date(), "Content-Type": "application/json" }); r.end(b === undefined ? "" : JSON.stringify(b)); };
  try {
    if (q.method === "OPTIONS") return send(200, {});
    if (p.startsWith("/functions/v1/command-engine")) {
      const res = await engine(new Request(u, { method: q.method, headers: Object.entries(q.headers).filter(([k]) => !["host", "connection", "content-length"].includes(k)), body: raw || undefined }));
      const t = await res.text(); if (res.status >= 400) console.log("ENGINE", res.status, q.method, p, t); r.writeHead(res.status, { ...cors, ...date(), "Content-Type": "application/json" }); return r.end(t);
    }
    if (p.startsWith("/functions/")) return send(200, { ok: true });
    if (p === "/auth/v1/token") return send(200, { access_token: "jwt-u1", refresh_token: "r", expires_in: 3600, user: { id: "u1", email: "test@example.com" } });
    if (p === "/test/state") return send(200, db.tables);
    if (p === "/test/set") { const b = JSON.parse(raw); db.tables[b.table] = b.rows; return send(200, {}); }
    if (p.endsWith("/rpc/my_lock")) return send(200, T("lock_partners")[0] ?? null);
    if (p.startsWith("/rest/v1/")) {
      const t = p.split("/").pop(); const f = [...u.searchParams].filter(([k, v]) => /^(eq|gte|in)\./.test(v));
      const hit = (x) => f.every(([k, v]) => v.startsWith("eq.") ? String(x[k]) === v.slice(3) : v.startsWith("gte.") ? x[k] >= v.slice(4) : v.includes(x[k]));
      const b = raw ? JSON.parse(raw) : null;
      if (q.method === "GET") return send(200, T(t).filter(hit));
      if (q.method === "POST" && Array.isArray(b)) { b.forEach((n) => { const o = T(t).find((x) => x.device_id === n.device_id && x.day === n.day); o ? Object.assign(o, n) : T(t).push(n); }); return send(201); }
      if (q.method === "POST") { const o = T(t).find((x) => x.id === b.id); o ? Object.assign(o, b) : T(t).push({ id: randomUUID(), created_at: new Date().toISOString(), ...b }); return send(201); }
      if (q.method === "PATCH") { T(t).filter(hit).forEach((x) => Object.assign(x, b)); return send(204); }
      if (q.method === "DELETE") { db.tables[t] = T(t).filter((x) => !hit(x)); return send(204); }
    }
    send(404, {});
  } catch (e) { console.log("MOCK", q.method, p, e.message); send(500, { error: e.message }); }
}).listen(8787, () => console.log("ready"));
