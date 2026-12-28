# محاميحو: read this before changing anything

Decisions made by the owner (December 2026). Do not undo them:
- Screen sharing, remote control and "trusted controllers" (المسؤولين) were removed on purpose. Do not bring them back.
- The phone and Windows apps have the same content. Both show the same files in `app-ui/`; change a screen there once.
- Apps are locked by ONE other person, from `/lock` on the website. The owner cannot open them; cancelling that person takes effect after 24 hours. The database enforces it (`20261224_life_app.sql`).
- Usage counts as long as an app or the computer is open, whether or not anything is touched (owner's decision, 28 December 2026). Only a dark screen, the lock screen and sleep stop it. «عاداتك» on Windows still uses real presence (`present`), so a computer left on at night is not a person awake.
- Sites and window titles (`SiteLog`) stay on the device that saw them: never upload them, never show them to the person who locks.
- The person who locks sees analytics only while the owner has «يشوف تحليلاتي» on (`share_stats`, off by default, checked by `lock_stats`). `dashboard/lock/stats.js` is a copy of `app-ui/stats.js`: keep them equal.
- «عاداتك» (goal, week, sleep, quick looks, focus, locks) is computed in `app-ui/insights.js`; `day_insights` holds one small summary per device per day, owner only. Never show a conclusion before there are enough days for it.
- Reminders, the pause before an app, the widget: `Daily.kt` / `Daily.cs`, same words in both. Updates install only the file whose sha256 GitHub publishes.
- `app-ui/life.js` reads tasks as people say them («بكرة الساعة 5 …») and holds the ready workouts and meals. No calorie counting or body targets: kept out on purpose.
- Sites are shown under the browser that opened them (an arrow on its row in «التحليلات»), not in a list of their own.
- Light and dark both exist (`app-ui/theme.js`); every new colour needs both.
- Keep the colours in `app-ui/app.css`.

Where things are: `app-ui/` screens, `android/` and `windows/` the native part (alarm, usage, locking), `dashboard/` website, `backend/supabase/` server.

Windows: read the time from `Wall`, never `DateTime.Now` (one real PC has a clock that jumps back while it is on). The server's `Date` header sets it.

Version: raise it in `android/app/build.gradle.kts` (versionCode too), `ControlMe.Agent.csproj`, `installer.iss` together. A push to `main` publishes a release; push to another branch first, `try.yml` then uses both apps on an emulator and on Windows and saves pictures to `ci-results-*`.

Server function: production imports `command-engine/index.ts` from this repository at a fixed commit, so a change there needs a new deploy.

Tests: `node tests/app-ui/e2e.mjs`, `node tests/dashboard/e2e.mjs`, `node tests/dashboard/lock.mjs`, `bash tests/run-all.sh`.
