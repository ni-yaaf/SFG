#!/bin/bash
# SFG sandbox helper — run the full clean-install verification cycle in ONE
# shell invocation (the sandbox kills background processes when a command
# ends, so the standalone server and its checks must share one call).
#
# The throwaway database it creates is marked as a disposable test database
# (the identification reset-test-database.mjs requires), and the server runs
# with its OWN disposable document storage directory
# (SFG_STORAGE_DIR=clean-test/storage) so test uploads can never mix with,
# and test tooling can never delete, the production document store in
# db/storage.
#
# Usage: bash scripts/run-clean-install-phases.sh
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

BASE=http://localhost:3100
DB=clean-test/custom.db
SECRET_FILE=clean-test/.secret
LOG=clean-test/server.log

prisma_cli() {
  if [ -x node_modules/.bin/prisma ]; then node node_modules/.bin/prisma "$@"; else bunx prisma "$@"; fi
}

wait_up() {
  for i in $(seq 1 40); do
    sleep 1
    code=$(curl -s -o /dev/null -w "%{http_code}" --max-time 2 "$BASE/api/setup" 2>/dev/null)
    if [ "$code" = "200" ]; then echo "server up after ${i}s"; return 0; fi
  done
  echo "SERVER FAILED TO START"; tail -5 "$LOG"; exit 1
}

start_server() {
  NODE_ENV=production PORT=3100 HOSTNAME=127.0.0.1 \
    DATABASE_URL="file:$ROOT/$DB" \
    NEXTAUTH_SECRET="$(cat $SECRET_FILE)" \
    SFG_STORAGE_DIR="$ROOT/clean-test/storage" \
    node .next/standalone/server.js >> "$LOG" 2>&1 &
  SERVER_PID=$!
}

kill_server() {
  [ -n "${SERVER_PID:-}" ] && kill "$SERVER_PID" 2>/dev/null
  wait "${SERVER_PID:-0}" 2>/dev/null
  sleep 1
  SERVER_PID=""
}

echo "=== 0. fresh throwaway DB ==="
mkdir -p clean-test
[ -s "$SECRET_FILE" ] || node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))" > "$SECRET_FILE"
rm -f "$DB"
rm -rf clean-test/storage # own disposable document storage, fresh per run
DATABASE_URL="file:$ROOT/$DB" prisma_cli db push --skip-generate >/dev/null 2>&1 || { echo "db push failed"; exit 1; }
DATABASE_URL="file:$ROOT/$DB" node scripts/reset-test-database.mjs --mark >/dev/null || { echo "marking failed"; exit 1; }
echo "db ready (marked disposable)"

# One throwaway test administrator for BOTH phases (phase 2 runs in a separate
# process and must sign into the book phase 1 created). Generated per run,
# passed via environment, never written to disk.
export SFG_TEST_EMAIL="sfg-clean-$(node -e "console.log(require('crypto').randomBytes(6).toString('hex'))")@example.invalid"
export SFG_TEST_PASSWORD="$(node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))")"
echo "throwaway test administrator for this run: $SFG_TEST_EMAIL"

echo "=== 1. start standalone, phase 1 ==="
: > "$LOG"
start_server
wait_up
node scripts/verify-clean-install.mjs "$BASE" --phase1
P1=$?

echo "=== 2. restart, phase 2 ==="
kill_server
: > "$LOG"
start_server
wait_up
node scripts/verify-clean-install.mjs "$BASE" --phase2
P2=$?

kill_server

echo "=== results ==="
echo "phase1 exit=$P1  phase2 exit=$P2"
[ "$P1" = "0" ] && [ "$P2" = "0" ]
