# Phases 2–5 (2026-12-15)

## Needs a one-time SQL run (Supabase > SQL Editor)
`backend/supabase/migrations/20261215_usage_limits.sql`
(usage_daily, usage_limits tables + `mode` column on app_rules)

## Backend (command-engine) — redeploy
- POST /device/usage  (device uploads its own per-app seconds for a day; 90-day retention)
- GET /device/rules now also returns `limits`

## Dashboard (auto-deploys on push)
- New "الاستهلاك" tab: today/avg, 7-day bars, top apps, daily limits (add/delete), alerts when a limit is reached, device comparison.
- "أوضاع جاهزة" (school / sleep / study) in the Rules tab: one tap on/off, built on scheduled block rules.
- Polish: focus states, bigger tap targets, subtle shadows.

## Android 0.4.0 (versionCode 9)
- UsageTracker: per-app foreground seconds for today from UsageStats events (needs Usage Access).
- Uploads usage every 5 min; "uploaded at" is stored only after the server confirms.
- Daily limits synced with rules; AppBlocker blocks an app once its limit is reached (needs Accessibility).
- New "استهلاكي" tab: the managed user sees exactly what is collected, own usage, limit and time left.
- New permission wizard ("تفعيل الحماية"): one button opens the next missing Settings screen; states re-read every 2 s.
  Includes battery exemption, Android 13 "restricted settings" help, optional maker autostart shortcut.
- Arabic RTL block screen (rule vs. limit reached), teal theme, forced RTL.

## NOT done
- Windows: no usage collection / limits yet (modes via schedules already work on Windows).
- Multiple controllers with roles, grouped commands across devices, smarter notifications, crash reporting, unit-test suite, FCM.
- Nothing here was compiled or run on a device.
