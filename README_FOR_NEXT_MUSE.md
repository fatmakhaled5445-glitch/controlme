# ControlMe — Handoff for the next Muse

You are receiving this project to deploy and finish it. Do not start from scratch.
Everything below is already built — your job is deployment, building, and end-to-end testing.

## What this is
ControlMe: remote management of Android + Windows devices from one controller
(Android / Windows / Web Dashboard), backend on Supabase.

Owner: Love. Language: reply in Egyptian Arabic, short and direct.
Design taste: minimal, clean, professional SaaS, Dark/Light, mobile-first.

## What is already done (verified, 44+ files)
- `docs/ARCHITECTURE.md` — architecture + command flow
- `backend/supabase/schema.sql` — 9 tables + RLS + `expire_stale_commands()`
- `backend/supabase/functions/command-engine/index.ts` — Edge Function:
  POST /commands, GET /commands?device_id=, POST /commands/:id/ack
- `backend/protocol.md` — 12 command types, JSON envelopes
- `backend/README.md` — curl test flow
- `android/` — Kotlin + Jetpack Compose agent (20 files, minSdk 26)
- `windows/` — C# .NET 8 + WPF agent (18 files)
- `README.md` — project summary + limits
- `DEPLOY.md` — full deployment guide in Arabic (follow it)
- Web Dashboard — already built as a Muse artifact named `controlme-dashboard`
  (13 sections, Arabic RTL, Dark/Light). It starts empty, pairing code valid
  10 minutes, and has a "local agent simulation" toggle in Settings.

## Command lifecycle (never fake it)
`pending → delivered → executing → success | failed`, plus `expired`.
A command must NOT be shown as executed before the device acks success.
`LOCK_DEVICE` on Android without Device Owner must fail with
`ENFORCEMENT_UNAVAILABLE`. Screen share / remote input require explicit
on-device consent and can be revoked anytime. No hidden surveillance,
no file/message access.

## What is NOT done / needs you
1. Create a Supabase project (free tier is enough), apply `schema.sql`
   in the SQL Editor, enable Realtime on `commands`, deploy `command-engine`,
   set secrets `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY`.
2. Connect the Web Dashboard to that Supabase project (URL + anon key in
   Settings) and turn OFF local agent simulation.
3. Build Windows agent on a Windows machine with .NET 8 SDK
   (`dotnet build`, then `dotnet publish ... -r win-x64`).
   It is Windows-only and cannot be built on Linux.
4. Build Android agent in Android Studio, add `google-services.json`
   for FCM, set `supabase.url` / `supabase.anonKey` in `local.properties`,
   build APK, install on a real device, grant Usage Access + Accessibility.
5. End-to-end test: pair a device → send PING → watch it go
   pending → delivered → executing → success → then LOCK_APP / UNLOCK_APP.
6. Report honestly what passed, what failed, and what is still a TODO
   (Device Owner provisioning, WebRTC screen-share transport,
   Windows remote-input injection are marked TODO in code).

## Secrets
There are NO credentials in this zip. Never invent a Supabase URL or key.
Ask the owner for the project URL + anon key, or create the project with her
and have her paste them. Never commit the service_role key into any app —
it lives only in Supabase secrets.

## First thing to do
Read `DEPLOY.md` and `README.md`, then ask the owner:
"Do you have a Supabase account/project already, or should we create one together?"
Then proceed step by step in DEPLOY.md order: Supabase → Dashboard → Windows → Android.
