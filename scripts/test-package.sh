#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
testdir=$(mktemp -d)
export ACDE_APP_DATA="$testdir/data" ACDE_APP_SOCKETS="$testdir/sockets"
mkdir -m 700 "$ACDE_APP_DATA" "$ACDE_APP_SOCKETS"
start_backend() {
  ACDE_APP_SOCKETS=$(mktemp -d "$testdir/window-XXXXXX")
  # A hard desktop logout leaves a Unix socket inode without a listener.
python3 - "$ACDE_APP_SOCKETS/saltcorn.sock" <<'PYTHON'
import socket, sys
with socket.socket(socket.AF_UNIX) as stale:
    stale.bind(sys.argv[1])
PYTHON
  bun --preload ./.acde/backend/acde-listen.js .acde/backend/server.js >>"$testdir/backend.log" 2>&1 &
  backend=$!
}
start_backend
cleanup() {
  kill "$backend" 2>/dev/null || true
  wait "$backend" || true
  tail -n 60 "$testdir/backend.log"
  rm -rf -- "$testdir"
}
trap cleanup EXIT
python3 scripts/smoke.py "$ACDE_APP_SOCKETS/3000.sock" "$testdir/test-password"
kill "$backend"
wait "$backend"
start_backend
python3 scripts/smoke.py "$ACDE_APP_SOCKETS/3000.sock" "$testdir/test-password"
