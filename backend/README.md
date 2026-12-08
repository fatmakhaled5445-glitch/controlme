# ControlMe — Backend

Supabase backend for ControlMe: PostgreSQL schema (with RLS), the
`command-engine` Edge Function, and the command protocol.

> Status: code is complete and runnable against a Supabase project.
> It is **not deployed** — deployment needs a Supabase project and
> credentials (see TODO at the bottom).

## Layout

```
controlme/
├── docs/
│   └── ARCHITECTURE.md              # components, data flow, security, limits
└── backend/
    ├── README.md                    # this file
    ├── protocol.md                  # command/ack JSON envelopes + command types
    └── supabase/
        ├── schema.sql               # full PostgreSQL schema + RLS + expiry fn
        └── functions/
            └── command-engine/
                └── index.ts         # Deno Edge Function (create / poll / ack)
```

## Prerequisites

- [Supabase CLI](https://supabase.com/docs/guides/cli) (`supabase --version`)
- A Supabase project (free tier is enough for MVP)
- Deno (only if you want to type-check the function locally)

## 1. Initialise & link

```bash
cd controlme/backend
supabase init          # only if this folder has no supabase/ config yet
supabase link --project-ref <your-project-ref>
```

## 2. Apply the schema

```bash
supabase db push
```

Or paste `supabase/schema.sql` into the Supabase Dashboard → SQL Editor
and run it. This creates all tables, indexes, the `expire_stale_commands()`
function, and the RLS policies.

Optional — expire stale commands every minute (requires `pg_cron`,
available on Supabase):

```sql
select cron.schedule('expire-commands', '* * * * *',
  $$select public.expire_stale_commands()$$);
```

## 3. Deploy the Edge Function

```bash
supabase functions deploy command-engine
```

Set the secrets (Dashboard → Edge Functions → Secrets, or CLI):

```bash
supabase secrets set SUPABASE_URL=https://<your-project-ref>.supabase.co
supabase secrets set SUPABASE_SERVICE_ROLE_KEY=<service-role-key>
```

Never commit the service-role key. It bypasses RLS, so it must only live
in Supabase secrets.

## 4. Environment variables (clients / agents)

| Variable | Where | Purpose |
|---|---|---|
| `SUPABASE_URL` | Edge Function secrets | Supabase project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Edge Function secrets | Server-side DB access |
| `SUPABASE_ANON_KEY` | Clients (Android/Windows/Web) | Public key for Auth + Realtime |

Clients authenticate with Supabase Auth and send the user's JWT as
`Authorization: Bearer <token>` on every call to the Edge Function.

## 5. Test with curl

Replace `<PROJECT_REF>`, `<ANON_KEY>`, `<USER_JWT>`, `<DEVICE_ID>`.

```bash
BASE="https://<PROJECT_REF>.supabase.co/functions/v1/command-engine"

# 1. Issue a command (controller)
curl -X POST "$BASE/commands" \
  -H "Authorization: Bearer <USER_JWT>" \
  -H "apikey: <ANON_KEY>" \
  -H "Content-Type: application/json" \
  -d '{"device_id":"<DEVICE_ID>","type":"PING","payload":{}}'

# 2. Agent polls pending commands
curl "$BASE/commands?device_id=<DEVICE_ID>&status=pending" \
  -H "Authorization: Bearer <USER_JWT>" \
  -H "apikey: <ANON_KEY>"

# 3. Agent acks delivery, then success (use the id from step 1)
curl -X POST "$BASE/commands/<COMMAND_ID>/ack" \
  -H "Authorization: Bearer <USER_JWT>" \
  -H "apikey: <ANON_KEY>" \
  -H "Content-Type: application/json" \
  -d '{"status":"delivered"}'

curl -X POST "$BASE/commands/<COMMAND_ID>/ack" \
  -H "Authorization: Bearer <USER_JWT>" \
  -H "apikey: <ANON_KEY>" \
  -H "Content-Type: application/json" \
  -d '{"status":"success","result":{"ok":true,"agent_version":"1.0.0"}}'
```

Expected: step 1 returns `201` with the command (`status: "pending"`);
step 2 returns the pending command; step 3 returns `200` with the updated
status. An invalid transition (e.g. acking `success` on an already
`success` command) returns `409`.

Realtime check (optional): subscribe to Postgres changes on the
`commands` table filtered by `device_id` and watch the row move from
`pending` → `delivered` → `success` as the acks land.

## TODO — needs Supabase project credentials

- [ ] Create a Supabase project and note its project ref / URL.
- [ ] `supabase link --project-ref <ref>` and `supabase db push`.
- [ ] Deploy `command-engine` and set `SUPABASE_URL` /
      `SUPABASE_SERVICE_ROLE_KEY` secrets.
- [ ] Enable Realtime on the `commands` table (Dashboard → Database →
      Replication) so agents/controllers receive live updates.
- [ ] Create the first user (Auth) and device rows, and test the curl flow
      above end to end.
- [ ] (Android only) Set up Firebase Cloud Messaging for wake-up pushes;
      FCM credentials are not part of this backend yet.
