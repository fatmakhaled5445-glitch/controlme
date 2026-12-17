# ControlMe — Command Protocol

Version: 1 (MVP). All messages are JSON over HTTPS (Edge Function) or
Supabase Realtime (Postgres changes on the `commands` table). The agent
never trusts a push payload alone — it always fetches the authoritative
command row before executing.

Timestamps are ISO 8601 UTC. Durations are seconds. Android apps are
identified by `package_name`; Windows apps by `app_id` (executable name
or full path, e.g. `notepad.exe`).

## 1. Command envelope (controller → backend → agent)

A command row in the `commands` table, delivered to the agent via Realtime
or `GET /commands?device_id=...`:

```json
{
  "id": "9b1f2c3a-0000-4000-8000-000000000000",
  "device_id": "7a2e1b3c-0000-4000-8000-000000000000",
  "issued_by": "5d4c3b2a-0000-4000-8000-000000000000",
  "type": "LOCK_APP",
  "payload": { "package_name": "com.example.game" },
  "status": "pending",
  "attempts": 0,
  "result": null,
  "error": null,
  "expires_at": "2026-11-25T00:05:00Z",
  "created_at": "2026-11-25T00:00:00Z"
}
```

| Field | Meaning |
|---|---|
| `id` | Command UUID (idempotency key — the agent must not execute the same `id` twice) |
| `device_id` | Target managed device |
| `issued_by` | Supabase user id of the controller (set server-side) |
| `type` | One of the command types below |
| `payload` | Type-specific arguments |
| `status` | `pending` → `delivered` → `executing` → `success` / `failed`, or `expired` |
| `expires_at` | After this time the command is `expired` and must not be executed |

## 2. Ack envelope (agent → backend)

`POST /commands/:id/ack` with body:

```json
{
  "status": "success",
  "result": { "ok": true, "locked": true },
  "error": null
}
```

| Field | Meaning |
|---|---|
| `status` | `delivered`, `executing`, `success`, or `failed` (`expired` is set server-side) |
| `result` | Optional JSON with the outcome (see per-command results below) |
| `error` | Optional machine-readable error string, e.g. `APP_NOT_INSTALLED`, `ENFORCEMENT_UNAVAILABLE`, `CONSENT_DENIED` |

Valid transitions only: `pending → delivered → executing → success|failed`.
A terminal state (`success`, `failed`, `expired`) never changes. An ack
after `expires_at` is recorded as `expired`.

The agent must ack in this order:
1. `delivered` — as soon as the command row is received.
2. `executing` — when execution starts (may be skipped for instant commands,
   going straight from `delivered` to `success`/`failed`).
3. `success` / `failed` — with `result` / `error`.

The controller UI shows a command as done only after the `success` ack.

## 3. Command types

Permission required = the command type string must be present in the
controller's `device_links.permissions` for that device. The device owner
is implicitly permitted for all types.

### LOCK_APP — lock an app until unlocked
Permission: `LOCK_APP`
```json
{ "package_name": "com.example.game" }
```
Windows equivalent: use `app_id` instead of `package_name`:
```json
{ "app_id": "game.exe" }
```
Result: `{ "ok": true, "locked": true }`

LOCK_APP is a device-local command lock, not an `app_rules` row: the
agent persists it on the device (surviving restarts and rule syncs)
until UNLOCK_APP or ALLOW_APP arrives. It does not create or change
backend rules, so a backend block rule for the same app still applies
after an UNLOCK_APP — the UNLOCK_APP result reports the real remaining
state in `locked`.

### UNLOCK_APP — remove a lock
Permission: `UNLOCK_APP`
```json
{ "package_name": "com.example.game" }
```
Removes the LOCK_APP command lock only; backend block rules are
unaffected.
Result: `{ "ok": true, "locked": false }` (`locked` stays `true` when
a backend block rule still covers the app)

### BLOCK_APP — permanently block an app (persistent rule)
Permission: `BLOCK_APP`
```json
{ "package_name": "com.example.game", "reason": "Policy: school hours" }
```
`command-engine` creates/updates the `app_rules` row (`action =
'block'`, no schedule) when the command is issued and puts its id in
`payload.rule_id`; the agent enforces immediately and its next rule
sync re-reads the same block from the backend. If the rule write
fails, the command is refused (HTTP 500) instead of acking a block
that would not persist.
Result: `{ "ok": true, "locked": true, "rule_id": "<uuid>" }`

### ALLOW_APP — remove a block / explicitly allow
Permission: `ALLOW_APP`
```json
{ "package_name": "com.example.game" }
```
`command-engine` deletes the app's `block`/`lock` `app_rules` rows at
issue time; the agent also clears any LOCK_APP command lock, so the
app really becomes usable.
Result: `{ "ok": true, "locked": false, "rule_id": "<uuid>" }`
(`rule_id` present when a rule was removed)

### TEMP_LOCK — lock an app for a limited time
Permission: `TEMP_LOCK`
```json
{ "package_name": "com.example.game", "duration_seconds": 3600 }
```
The agent auto-unlocks after `duration_seconds` and reports the unlock in
`usage_events` / `activity_logs`.
Result: `{ "ok": true, "locked_until": "2026-11-25T01:00:00Z" }`

### LOCK_DEVICE — lock the device screen
Permission: `LOCK_DEVICE`
```json
{}
```
Android: locks via Device Admin `lockNow()` while the device owner keeps
ControlMe enabled as a device admin (Settings > Security > Device admin
apps; the agent's home screen deep-links there). Without it, returns
`failed` with `error: "ENFORCEMENT_UNAVAILABLE: Device Admin is not enabled..."`.
Windows: locks the session via `LockWorkStation` (Win+L equivalent).
Result: `{ "ok": true, "locked": true, "via": "device_admin" }` (Android)

### PRESS_HOME / PRESS_BACK — remote navigation (Android only)
Permission: `PRESS_HOME` / `PRESS_BACK`
```json
{}
```
Android: performs the Accessibility global action (Home / Back) through
the same service the owner enabled for app blocking. Success only when
the system confirms the action ran; without the service, returns
`failed` with `error: "ENFORCEMENT_UNAVAILABLE..."`. Windows returns
`failed` with `error: "NOT_SUPPORTED: ... Android-only"`.
Result: `{ "ok": true, "action": "home" }` / `{ "ok": true, "action": "back" }`

Authentication (Option B): agents authenticate to command-engine with
a per-device token (`Authorization: Bearer cm_live_…`, created in the
Dashboard, shown once, stored server-side as SHA-256 hash only in
`device_tokens`, revocable instantly). The token authorises only that
device's `GET /commands`, `POST /commands/:id/ack`,
`POST /device/heartbeat`, `GET /device/rules` and
`POST /device/fcm-token`; it can never issue commands. Owners manage
tokens via `POST /device/tokens`, `GET /device/tokens?device_id=…` and
`POST /device/tokens/:id/revoke` (owner JWT). Agents store the token
encrypted on-device (DPAPI on Windows, Android Keystore on Android).

Delivery note: after queueing a command for an Android device,
command-engine sends a best-effort FCM data push (`{type:"command"}`) to
wake the agent immediately; the push carries no payload and its result
(`fcm: "sent"|"skipped"|"failed"` in the create response) never counts
as delivery. Polling remains the fallback. FCM needs the
`FCM_SERVICE_ACCOUNT_JSON` Edge Function secret and the device's
`devices.fcm_token` (uploaded by the agent once device auth lands).

### UNLOCK_DEVICE — request unlock
Permission: `UNLOCK_DEVICE`
```json
{}
```
Note: unlocking a secured device remotely is not possible on stock
Android/Windows without the user's credentials. This command is accepted
for managed (e.g. kiosk / Device Owner) setups only; otherwise the agent
must return `failed` with `error: "NOT_SUPPORTED"`. Never fake a success.
Result: `{ "ok": true }` or failure as above.

### GET_INSTALLED_APPS — list installed apps
Permission: `GET_INSTALLED_APPS`
```json
{}
```
Result:
```json
{
  "ok": true,
  "apps": [
    { "package_name": "com.example.game", "label": "Example Game", "version": "1.2.3" }
  ]
}
```
Windows apps use `app_id` / `label` instead of `package_name`.

### GET_USAGE — usage report for a period
Permission: `GET_USAGE`
```json
{ "from": "2026-11-24T00:00:00Z", "to": "2026-11-25T00:00:00Z" }
```
Result:
```json
{
  "ok": true,
  "usage": [
    { "package_name": "com.example.game", "duration_seconds": 5400 }
  ]
}
```

### START_SCREEN_SHARE — begin a consented screen-share session
Permission: `START_SCREEN_SHARE`
```json
{ "session_id": "<screen_sessions.id>", "remote_input": false }
```
Preconditions: a `screen_sessions` row with `status = 'active'` and
`consent_granted_at` set (granted on-device by the device owner). If
consent is missing, the Edge Function rejects the command (409) and the
agent must never start sharing. Media is never stored by the backend.
Result: `{ "ok": true, "session_id": "<uuid>" }`

### STOP_SCREEN_SHARE — end a screen-share session
Permission: `STOP_SCREEN_SHARE`
```json
{ "session_id": "<screen_sessions.id>" }
```
Result: `{ "ok": true }`

### TAKE_SCREENSHOT — one still image of the screen (Android)
Permission: `TAKE_SCREENSHOT`
Payload: `{}`. Needs the on-device screen-share consent and the
Accessibility service (Android 11+). The image is uploaded through
`POST /device/screen-frame` and shown in the dashboard; nothing is kept
after consent is withdrawn. Windows agents fail it as unknown (no silent capture).

### PING — connectivity / liveness check
Permission: `PING`
```json
{}
```
Result: `{ "ok": true, "agent_version": "1.0.0", "timestamp": "2026-11-25T00:00:00Z" }`

## 4. Error codes (agent → controller, in `error` / `result`)

| Code | Meaning |
|---|---|
| `APP_NOT_INSTALLED` | Target app is not installed on the device |
| `ENFORCEMENT_UNAVAILABLE` | Platform cannot enforce this (e.g. no Device Owner on Android, no admin on Windows) |
| `CONSENT_DENIED` | Device owner declined the on-device prompt |
| `NOT_SUPPORTED` | Command cannot be performed on this platform at all |
| `TIMEOUT` | Execution timed out on the device |
| `UNKNOWN` | Unexpected agent-side failure (include detail in `result`) |

## 5. Pairing (device linking) — summary

Pairing is not a command; it uses `device_links` directly:
1. Controller requests a link → row created with `status = 'pending'`,
   a short `pairing_code`, and `expires_at` (10 minutes).
2. Code is shown as QR / typed code on the managed device.
3. Device owner approves on-device → `status = 'approved'`,
   `pairing_code` cleared, `approved_at` set, owner-chosen `permissions`.
4. Owner can revoke at any time → `status = 'revoked'`, `revoked_at` set;
   revoked links grant nothing.


## Cancelling a command (owner only)

`POST /commands/:id/cancel` (user JWT of the device owner).

- Only `pending` commands can be cancelled (the device has not acked
  `delivered` yet). Any other status returns `409`.
- A cancelled command is stored as `status = expired` with
  `error = CANCELLED_BY_CONTROLLER`; the dashboard shows it as cancelled.
- Race: if the device had already fetched the command a moment before the
  cancel and then reports `success`/`failed`, the engine records that real
  outcome with `error = RAN_AFTER_CANCEL`. A cancel never hides something
  that actually ran.
- `POST /commands` also runs `expire_stale_commands()` best-effort, so
  commands past `expires_at` do not stay `pending` when pg_cron is off.
