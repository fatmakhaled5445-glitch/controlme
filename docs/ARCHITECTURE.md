# ControlMe — Architecture

## Overview

ControlMe is a remote device management system. A **Controller** (Android app,
Windows app, or Web Dashboard) issues commands to **Managed Devices** (Android
or Windows agents). A device can be both a controller and a managed device,
depending on the links and roles granted to it.

```
                    ┌────────────────────┐
                    │   Web Dashboard    │
                    │  (Controller UI)   │
                    └────────┬───────────┘
                             │ HTTPS / Realtime
┌──────────────────┐         │         ┌──────────────────┐
│ Android          │         │         │ Windows          │
│ Controller App   ├─────────┤         │ Controller App   │
│ (Kotlin/Compose) │         ▼         │ (C# / .NET)      │
└──────────────────┘  ┌────────────────────────┐  └──────────────────┘
                      │  Supabase (Backend)  │
                      │  ┌──────────────────┐│
                      │  │ Auth (JWT)       ││
                      │  │ PostgreSQL + RLS ││
                      │  │ Realtime         ││
                      │  │ Edge Functions   ││
                      │  │  └ command-engine││
                      │  └──────────────────┘│
                      └──────┬───────┬───────┘
                             │       │
              Realtime/FCM   │       │ Realtime / poll
                             ▼       ▼
                    ┌──────────────┐  ┌──────────────┐
                    │ Android Agent│  │ Windows Agent│
                    │ (managed)    │  │ (managed)    │
                    └──────────────┘  └──────────────┘
```

## Components

| Component | Technology | Responsibility |
|---|---|---|
| Web Dashboard | Web app (to be built) | Controller UI: devices, apps, commands, schedules, logs |
| Android Controller | Kotlin + Jetpack Compose | Controller UI on mobile |
| Windows Controller | C# + .NET (WPF/WinUI) | Controller UI on desktop |
| Android Agent | Kotlin service | Executes commands on Android; enforces app locks via Device Owner / Accessibility where permitted |
| Windows Agent | C# + .NET service | Executes commands on Windows; enforces app rules, screen share, remote input |
| Supabase Auth | Supabase | Email/OAuth login, JWTs, `auth.uid()` |
| PostgreSQL | Supabase Postgres | Source of truth: profiles, devices, links, commands, rules, schedules, logs |
| Realtime | Supabase Realtime | Push command rows to agents and status updates to controllers |
| Edge Function `command-engine` | Deno / TypeScript | Validates, creates, and acks commands; enforces state machine |
| FCM | Firebase Cloud Messaging | Wake-up push for Android agents when Realtime is unavailable / app is backgrounded |
| Optional WebSocket | Secure WebSocket relay | Low-latency channel for screen-share signalling / remote input; only used when a live session is active and consented |

## Command Flow (end to end)

```
Controller                        Supabase                      Managed Agent
    │                                 │                               │
    │ 1. POST /commands               │                               │
    │    (JWT, device_id, type,       │                               │
    │     payload)                    │                               │
    ├────────────────────────────────►│                               │
    │                                 │ 2. command-engine validates   │
    │                                 │    link + permission, inserts │
    │                                 │    row status = pending       │
    │                                 │ 3. Realtime broadcast on      │
    │                                 │    commands channel (+ FCM    │
    │                                 │    wake-up for Android)       │
    │                                 ├───────────────────────────────►│
    │                                 │                               │
    │                                 │ 4. Agent fetches command,     │
    │                                 │    POST /commands/:id/ack     │
    │                                 │    status = delivered         │
    │                                 │◄──────────────────────────────┤
    │                                 │ 5. Agent executes (status =   │
    │                                 │    executing), then acks       │
    │                                 │    success | failed + result  │
    │                                 │◄──────────────────────────────┤
    │ 6. Controller sees status via   │                               │
    │    Realtime subscription on     │                               │
    │    commands row                 │                               │
    │◄────────────────────────────────┤                               │
```

Status lifecycle:

```
pending ──► delivered ──► executing ──► success
    │           │             │           │
    │           │             └──────────► failed
    │           └────────────────────────► (expired from any state
    └────────────────────────────────────  via expiry sweep)
```

Rules:
- Only forward transitions are allowed; a terminal state (`success`,
  `failed`, `expired`) never changes.
- `expired` is applied by the database function `expire_stale_commands()`
  (run on a schedule) or by the Edge Function when an ack arrives after
  `expires_at`.
- The controller UI must never show a command as executed until the agent
  has acked `success` (or `failed` with a reason).

## Security Model

### RBAC (application level)
Roles are stored on `device_links.role`:
- `owner` — owns the managed device; can approve/revoke links, grant or
  remove controller permissions, and approve screen-share sessions.
- `controller` — may issue only the commands the owner granted (see
  `device_links.permissions`, a JSONB set such as
  `["LOCK_APP","GET_INSTALLED_APPS"]`).
- `managed` — the device-side role; the agent authenticates as the device
  owner's account (or a device-scoped credential) and may only read/ack its
  own commands.

The Edge Function enforces permissions on every write; RLS is the second
layer, not the only layer.

### Row Level Security (PostgreSQL)
- Every row carries an owner (`user_id`) or is reachable through a
  `device_links` row.
- Policies in `schema.sql` ensure a user can only SELECT/INSERT/UPDATE rows
  for devices they own or are linked to (approved link), and only commands
  for those devices.
- The Edge Function uses the service-role key for server-side writes
  (e.g. inserting `activity_logs`), but still validates the caller's JWT
  and link before acting — service role bypasses RLS, so the function is
  the trust boundary and must never trust the client-supplied `issued_by`.

### Transport & storage
- All traffic over HTTPS (Supabase API) and WSS (Realtime / WebSocket).
- No secrets in code: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`,
  `SUPABASE_ANON_KEY`, and FCM credentials come from environment / Supabase
  secrets.
- Pairing codes are short-lived (see `device_links.expires_at`) and are
  single-use: approving a link clears the code.
- Screen-share sessions require explicit on-device consent
  (`screen_sessions.consent_granted_at` must be set by the managed device
  itself); there is no silent observation. The backend stores no screen
  content — media flows peer-to-peer / via the relay only while a consented
  session is live.

## Why Supabase Realtime + FCM + optional WebSocket

- **Supabase Realtime** is the primary command channel: Postgres changes
  on the `commands` table are broadcast to subscribed agents and
  controllers with no extra infrastructure. It is enough for the whole
  command lifecycle (issue → deliver → execute → ack).
- **FCM** is a wake-up mechanism for Android only. Realtime needs a live
  connection; a backgrounded/killed Android app may miss it. A data-only
  FCM message tells the agent to reconnect and poll
  `GET /commands?device_id=...`. FCM carries no command payload beyond
  `command_id` — the agent always fetches the authoritative row.
- **Secure WebSocket** is optional and only for live sessions (screen share
  signalling, remote mouse/keyboard). It is not needed for commands, rules,
  or schedules, and it is never used for background surveillance.

## Platform Limits (must be respected, not worked around)

### Android
- **Device Owner** (`Android Enterprise`) is the only way to silently
  block/uninstall apps or enforce policies. It requires provisioning the
  device as fully managed (factory reset or QR provisioning) — it cannot be
  granted to an already-set-up personal device by an app.
- Without Device Owner, app locking relies on the **Accessibility Service**
  / **UsageStats** + overlay, which the user must enable manually and can
  disable at any time. The agent must report honestly when enforcement is
  unavailable (`result.error = "ENFORCEMENT_UNAVAILABLE"`).
- Screen sharing requires `MediaProjection` with a user-visible consent
  dialog on every session start. Remote control of another Android device's
  input is not possible through public APIs.
- Background execution is limited by Doze / battery optimisation; FCM
  high-priority data messages are the reliable wake-up path.

### Windows
- Blocking an app requires admin rights on the managed machine (e.g. a
  service running as SYSTEM / admin, AppLocker / Software Restriction
  Policies, or a process watcher). A standard-user agent can only monitor
  and request; it cannot reliably block.
- Remote mouse/keyboard requires the on-device agent running with
  sufficient privileges and explicit per-session consent from the device
  owner. Windows UAC prompts cannot be controlled remotely.
- Screen capture uses the Windows Graphics Capture API, which requires
  user consent per session.

## Modularity / Future Platforms

- The command envelope (`backend/protocol.md`) is platform-agnostic JSON.
  A new platform (macOS, Linux, iOS) only needs an agent that implements
  the envelope and the ack state machine — no backend change.
- Controller UI and device-agent code are separate modules; the controller
  never talks to an agent directly, only through Supabase.
- `app_rules` use `package_name` (Android) or `app_id` (Windows, e.g.
  executable name / path) in the same table, distinguished by
  `devices.platform`.
