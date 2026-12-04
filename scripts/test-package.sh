#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
testdir=$(mktemp -d)
export ACDE_APP_DATA="$testdir/data" ACDE_APP_SOCKETS="$testdir/sockets"
mkdir -m 700 "$ACDE_APP_DATA" "$ACDE_APP_SOCKETS"
bun --preload ./.acde/backend/acde-listen.js .acde/backend/server.js >"$testdir/backend.log" 2>&1 &
backend=$!
cleanup() {
  kill "$backend" 2>/dev/null || true
  wait "$backend" || true
  tail -n 60 "$testdir/backend.log"
  rm -rf -- "$testdir"
}
trap cleanup EXIT
python3 scripts/smoke.py "$ACDE_APP_SOCKETS/3000.sock"
