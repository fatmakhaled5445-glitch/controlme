# ControlMe — Windows Agent

Managed-device agent for Windows. Polls Supabase for commands, enforces app
rules locally, and shows a status window with consent toggles. Part of the
ControlMe system (see `../README.md` at the repo root when present).

## Build & run

Requires **.NET 8 SDK** and **Windows** (WPF + registry/process APIs are
Windows-only; the project will not build on Linux/macOS).

```powershell
cd windows
copy src\ControlMe.Agent\appsettings.example.json src\ControlMe.Agent\appsettings.json
# edit appsettings.json: SupabaseUrl, SupabaseAnonKey, DeviceId (from the dashboard QR link flow)
dotnet build ControlMe.Windows.sln -c Release
dotnet run --project src\ControlMe.Agent\ControlMe.Agent.csproj
```

Or set environment variables instead of `appsettings.json`:
`CONTROLME_SUPABASE_URL`, `CONTROLME_SUPABASE_ANON_KEY`, `CONTROLME_DEVICE_ID`.

> `appsettings.json` is gitignored — never commit real keys. No credentials
> are hardcoded anywhere in this project.

## What the agent does

| Feature | How | Needs admin? |
|---|---|---|
| Poll commands & ack status (`Pending → Delivered → Executing → Success/Failed/Expired`) | Supabase REST (`Core/SupabaseClient.cs`), 5 s poll | No |
| List installed programs | Registry Uninstall keys (64/32-bit) + running GUI processes | No |
| Block / allow app | Local SQLite rule + process watcher kills the exe | No |
| Scheduled block/allow | Rules carry `AllowedFrom/AllowedUntil`; enforced locally every 2 s, survives offline | No |
| Lock workstation | `LockWorkStation` (Win+L equivalent) | No |
| Usage snapshot | Foreground processes + working set | No |
| Screen sharing | **Consent-gated**: on-device dialog per session; user can revoke anytime | No |
| Remote mouse/keyboard | **Consent-gated + not yet wired**: `SendInput` injection exists only behind the consent check and throws until the WebRTC data channel lands | No |
| Tamper-proof blocking (AppLocker / SRP) | **Not implemented on purpose** — `AppBlocker.ApplyAppLockerPolicy` throws `NotSupportedException`. Needs local admin + explicit opt-in | **Yes** |

## Admin vs non-admin

- **Default (user-level):** everything in the table above except AppLocker.
  A user who can kill the agent process can bypass blocking — this is the
  documented MVP limit. The agent logs every block event to local SQLite
  (`%LOCALAPPDATA%\ControlMe\rules.db`, table `block_events`).
- **Admin (optional, future):** AppLocker/SRP rules for tamper-proof
  enforcement, and running as a Windows Service so the agent survives
  logoff. Neither is wired up yet; do not run the agent elevated expecting
  stronger enforcement — it will not happen silently.

## Install as a Windows Service (optional, future)

The agent is currently a WPF app, not a service. The service path is
designed, not built:

```powershell
# When a service host is added (separate headless exe sharing Core/):
sc.exe create ControlMeAgent binPath= "C:\Program Files\ControlMe\ControlMe.Agent.Service.exe" start= auto
sc.exe start ControlMeAgent
sc.exe delete ControlMeAgent   # to remove
```

The service would run as `NT AUTHORITY\LocalService` (least privilege) and
share the same `Core/` command engine and SQLite rules DB. The WPF window
remains the user-facing consent surface — a service alone must never start
screen sharing, because consent requires an interactive desktop session.

## Consent flow (screen share / remote input)

1. Controller sends `START_SCREEN_SHARE`.
2. Agent shows a modal dialog **on this device**: "A ControlMe administrator
   wants to view this screen. Allow?" — the admin cannot bypass it.
3. Only on **Allow** does a session start; a banner/session state is visible
   in the agent window, and the user can stop it at any time.
4. Remote mouse/keyboard is a **separate** toggle and stays view-only unless
   also allowed for that session. Revoking either toggle ends the session.
5. MVP transport is a placeholder: frames are **not** sent yet. Planned
   transport is WebRTC, signalled via Supabase Realtime on
   `screen_share:{device_id}` (see `TODO` in `Core/ScreenShareService.cs`).

## Project layout

```
ControlMe.Windows.sln
src/ControlMe.Agent/
  ControlMe.Agent.csproj   net8.0-windows, WPF, Microsoft.Data.Sqlite, System.Text.Json
  Program.cs               entry point + AgentConfig (appsettings.json / env)
  App.xaml[.cs]            WPF app + light theme
  Themes/Light.xaml        light theme resources (Dark.xaml planned)
  MainWindow.xaml[.cs]     status, linked account, installed programs, consent toggles, log
  Core/
    Models.cs              Device, Command, CommandStatus, AppRule, InstalledApp
    SupabaseClient.cs      PostgREST poll/ack/heartbeat/rules; no hardcoded secrets
    CommandExecutor.cs     LOCK/UNLOCK/BLOCK/ALLOW_APP, TEMP_LOCK, GET_INSTALLED_APPS, GET_USAGE,
                           PING, START/STOP_SCREEN_SHARE, LOCK_DEVICE
    AppBlocker.cs          2 s process watcher, SQLite rules, schedule-aware; AppLocker stub
    ScreenShareService.cs  consent state machine; SendInput gated; WebRTC TODO
  Services/AgentService.cs background poll loop + status transitions
  appsettings.example.json copy to appsettings.json (gitignored)
  Properties/launchSettings.json
```

## Honest limits

- No command is reported `Success` until the device actually executes it.
- A blocked app may flash briefly before the 2 s watcher kills it.
- Screen-share frames and remote input are not transported yet (consent
  gating is real; the WebRTC channel is the next milestone).
- Realtime (websocket) is not wired yet — polling every 5 s is the MVP transport.
