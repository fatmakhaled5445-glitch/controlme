# Phase 1 changes (2026-12-14)

Backend (`backend/supabase/functions/command-engine/index.ts`) — needs redeploy
- New `POST /commands/:id/cancel` (owner, pending only), honest race handling.
- Best-effort `expire_stale_commands()` on every new command.
- Route list now includes cancel + screen routes.

Dashboard (`dashboard/index.html`) — auto-deploys via Vercel on push
- Removed the "لقطة شاشة" button (no backend/agent support: it always failed).
- Command list: real status (expired/cancelled), "إلغاء" button for pending commands.
- "حذف الجهاز" card (two taps) to remove old/fake devices.

Agents
- Android: pair/start sends real version (BuildConfig).
- Windows: heartbeat and pair/start send the real assembly version; version bumped to 0.3.3.
