# ControlMe — Android Agent (Managed Device)

Kotlin + Jetpack Compose agent. minSdk 26, targetSdk 34, version `0.1.0-mvp`.
It receives commands from the Supabase backend, executes them on-device, and
acks the real result (Pending → Delivered → Executing → Success/Failed).
It never reports success before execution, and never spies silently.

## Build

1. Open `android/` in Android Studio (Hedgehog or newer, JDK 17).
2. Create the Firebase project and download **`google-services.json`** into
   `android/app/google-services.json` (required for FCM; the build applies the
   `com.google.gms.google-services` plugin only when the file exists, so the
   agent still builds without it). Without it, FCM wake-ups are off
   and the agent relies on the 15 s poll only. For the wake-up push itself,
   command-engine also needs the `FCM_SERVICE_ACCOUNT_JSON` Edge Function
   secret (Firebase service-account JSON, set by the project owner in
   Supabase — never in the app) and the agent uploads its registration
   token to `devices.fcm_token` once device auth lands.
3. Create `android/local.properties` (never commit it):
   ```properties
   supabase.url=https://YOUR-PROJECT.supabase.co
   supabase.anon.key=YOUR-ANON-KEY
   ```
   No Supabase URL/key is hardcoded anywhere in this module. If they are
   empty, `SupabaseClient.isConfigured` is false and polling is a no-op.
4. Sync Gradle, then Run on a device/emulator (API 26+).

> No Gradle wrapper is committed yet — run `./gradlew` after generating one
> in Android Studio, or use the IDE's Run button (recommended for MVP).

## First run / permissions (all granted by the device owner, in Settings)

| Permission | How to grant | Why |
|---|---|---|
| Usage Access (`PACKAGE_USAGE_STATS`) | In-app button → Settings → Usage access → ControlMe | Detect foreground app + usage stats |
| Accessibility service | In-app button → Settings → Accessibility → ControlMe | Show the block screen when a blocked app opens; also runs PRESS_HOME/PRESS_BACK |
| Device Admin | In-app button → system prompt (or Settings → Security → Device admin apps) | LOCK_DEVICE screen lock (`lockNow`); policy requests force-lock only |
| Notifications (`POST_NOTIFICATIONS`) | System prompt on first start | Foreground-service notification |
| Overlay (`SYSTEM_ALERT_WINDOW`) | Settings → Draw over other apps (if prompted) | Block screen reliability on some OEMs |

## What the agent does

- `CommandService` (foreground service): every 15 s it syncs
  `GET /rest/v1/app_rules?device_id=eq.<id>`, polls actionable commands
  (`status=in.(pending,delivered,executing)`), then heartbeats;
  FCM (`FcmService`) wakes it sooner. Each command is acked
  Delivered → Executing → Success/Failed with the real result/error.
- `CommandExecutor`: `PING`, `GET_INSTALLED_APPS`, `GET_USAGE`,
  `LOCK_APP`/`UNLOCK_APP`, `BLOCK_APP`/`ALLOW_APP`, `TEMP_LOCK`,
  `LOCK_DEVICE` (Device Admin `lockNow`, fails honestly when Device
  Admin is off; `UNLOCK_DEVICE` stays `NOT_SUPPORTED`),
  `PRESS_HOME`/`PRESS_BACK` (Accessibility global actions, success
  only when the system confirms), `START_SCREEN_SHARE`
  (consent-gated, see below). Enforcement layers
  mirror the Windows agent and `backend/protocol.md`: LOCK_APP command
  locks are device-local and survive rule syncs, BLOCK_APP enforces
  immediately and hands over to the backend `app_rules` row on the
  next sync, scheduled rules are evaluated locally (ISO days,
  overnight windows), TEMP_LOCK expiries persist, and ALLOW_APP
  clears every layer. UNLOCK_APP reports the real remaining state.
- `AppBlocker` (Accessibility): shows `BlockedActivity` when a blocked app
  comes to the foreground, and re-checks the foreground app every 5 s
  so a scheduled window opening (or a lock command landing) enforces
  without waiting for a window change. `BootReceiver` restarts the
  service after reboot (only if the device was linked).

## Device Owner — what changes, and what does NOT happen automatically

This build **does not assume Device Owner**. Without it, app lock is
best-effort: the blocked app is still installed and can be opened, but the
block screen appears immediately on top; the agent cannot silently kill
another app or hide it from the launcher. That is an Android platform limit,
not a bug.

**Official provisioning only** (never sideload a fake owner):

- Factory-reset / new device, QR enrolment:
  `Settings → set up with QR` using a provisioning QR generated from the
  backend, or `adb shell dpm set-device-owner com.controlme.agent/.receiver.DeviceAdminReceiver`
  on a fresh device with no accounts (debug only).
- With Device Owner, `LOCK/BLOCK` would call
  `DevicePolicyManager.setApplicationHidden()` / `setPackagesSuspended()`
  and `AppBlocker` becomes unnecessary. That path is **not wired yet** — the
  next step is a `DeviceAdminReceiver` + a `DeviceOwnerPolicy` branch inside
  `CommandExecutor` that checks `dpm.isDeviceOwnerApp(packageName)` first.
  Until then, claiming "hidden/suspended" would be false.

## What is NOT possible on stock Android

- Silently reading files, SMS, or messages — never attempted, no such code.
- Screen sharing without consent: `START_SCREEN_SHARE` fails unless the
  device owner enabled the in-app "Allow screen sharing" switch, and the
  MediaProjection capture itself still shows Android's system prompt at
  session start.
- Remote mouse/keyboard control of another Android app: not possible via
  public APIs (that capability is Windows-only, and consent-gated there).
- Forcing Usage Access / Accessibility on: the user must grant them in
  Settings; the app only deep-links there.

## Files

```
settings.gradle.kts / build.gradle.kts / gradle.properties
app/build.gradle.kts
app/src/main/AndroidManifest.xml
app/src/main/java/com/controlme/agent/
  MainActivity.kt          Compose UI: status, link state, apps, consent toggles
  ControlMeApp.kt          Application + notification channel
  data/Models.kt           Device / Command / CommandStatus (matches backend)
  data/SupabaseClient.kt   PostgREST client (BuildConfig URL/key, no hardcoding)
  service/CommandService.kt  Foreground service, 15 s poll + ack state machine
  service/CommandExecutor.kt Command handling, block-list, usage stats
  service/AppBlocker.kt    Accessibility-based block overlay
  service/FcmService.kt    FCM wake-up + token storage
  receiver/BootReceiver.kt Restart after reboot
  ui/BlockedActivity.kt    Block screen
app/src/main/res/xml/accessibility_service_config.xml
app/src/main/res/xml/network_security_config.xml  (cleartext forbidden)
```

## TODO (next steps, in order)

1. Supabase Auth sign-in + QR/link-code enrolment (replaces the `TODO` in
   `MainActivity` and the placeholder token store in `CommandService` —
   move tokens to `EncryptedSharedPreferences`).
2. `DeviceAdminReceiver` + Device Owner branch in `CommandExecutor`.
3. MediaProjection screen-share session (system prompt + WebRTC/WebSocket).
4. WorkManager-based poll fallback if the foreground service is stopped.
