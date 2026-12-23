#!/usr/bin/env bash
# Runs every automated check in this repo. Usage: bash tests/run-all.sh
# Needs: node 22+, Playwright + Chromium (dashboard), a local PostgreSQL
# (database), and a .NET 8 SDK with WindowsDesktop targets (Windows build).
# Sections whose tool is missing are reported as SKIPPED, not passed.
set -u
cd "$(dirname "$0")/.."
pass=0; fail=0; skip=0
run(){ local name="$1"; shift; echo "== $name"; if "$@"; then echo "   PASS"; pass=$((pass+1)); else echo "   FAIL"; fail=$((fail+1)); fi; }
skipped(){ echo "== $1"; echo "   SKIPPED ($2)"; skip=$((skip+1)); }

run "Edge Function (command-engine) route tests" \
  bash -c "cd tests/engine && node --import ./register.mjs --test engine.test.mjs"

if command -v psql >/dev/null && psql -lqt >/dev/null 2>&1; then
  run "Database schema + migrations (fresh DB, applied twice) + RLS isolation" bash -c '
    set -e; db=cm_test_$$; createdb $db; trap "dropdb $db" EXIT
    p(){ psql -q -v ON_ERROR_STOP=1 -d $db -f "$1" >/dev/null 2>&1 || { psql -v ON_ERROR_STOP=1 -d $db -f "$1"; exit 1; }; }
    p tests/db/auth_stub.sql
    for i in 1 2; do p backend/supabase/schema.sql; for f in backend/supabase/migrations/*.sql; do p "$f"; done; done
    psql -q -v ON_ERROR_STOP=1 -d $db -f tests/db/rls_test.sql 2>&1 | grep -q "RLS OK"
    psql -q -v ON_ERROR_STOP=1 -d $db -f tests/db/lock_test.sql 2>&1 | grep -q "LOCK OK"'
else skipped "Database tests" "no reachable PostgreSQL (psql)"; fi

if node -e "require('playwright')" 2>/dev/null; then
  run "Dashboard end-to-end (Chromium, mocked backend)" node tests/dashboard/e2e.mjs
  run "Locking page" node tests/dashboard/lock.mjs
  run "Tasks, plans, meals" node tests/app-ui/life.mjs
  run "Habit sums" node tests/app-ui/insights.mjs
  run "Shared phone/Windows screens" node tests/app-ui/e2e.mjs
else skipped "Dashboard end-to-end" "playwright not installed"; fi

if command -v dotnet >/dev/null && ls "$(dirname "$(readlink -f "$(command -v dotnet)")")"/sdk/*/Sdks/Microsoft.NET.Sdk.WindowsDesktop >/dev/null 2>&1; then
  run "Windows agent compiles" dotnet build windows/src/ControlMe.Agent/ControlMe.Agent.csproj -p:EnableWindowsTargeting=true -c Release -nologo -v q
else skipped "Windows agent build" "needs the Microsoft .NET 8 SDK (with WindowsDesktop)"; fi

echo; echo "passed: $pass  failed: $fail  skipped: $skip"
[ "$fail" -eq 0 ]
