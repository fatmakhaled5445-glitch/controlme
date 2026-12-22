#!/usr/bin/env bash
# Unit tests for the phone's screen-time arithmetic. Needs kotlinc.
set -e
cd "$(dirname "$0")/../.."
out=$(mktemp -d); trap 'rm -rf "$out"' EXIT
"${KOTLINC:-kotlinc}" android/app/src/main/java/com/controlme/agent/service/UsageMath.kt tests/android/UsageMathTest.kt \
  -include-runtime -d "$out/t.jar" 2>&1 | grep -v "^warning" || true
java -jar "$out/t.jar"
