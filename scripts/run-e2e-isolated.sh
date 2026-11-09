#!/bin/bash
# SFG — run the E2E verification suite against a DISPOSABLE database.
#
# Creates a throwaway SQLite database, marks it as a disposable test database
# (the identification reset-test-database.mjs requires), starts the standalone
# production server on :3200 pointed at it — with its OWN disposable document
# storage directory (SFG_STORAGE_DIR=e2e-test/storage, so test uploads can
# never mix with, and test tooling can never delete, the production document
# store in db/storage) — runs the E2E suite (which bootstraps the setup wizard
# itself, demo off, with a randomly generated test administrator), then
# DISCARDS the database. The live book on :3000 is never touched, and no
# cleanup of real data is ever needed.
#
# Prerequisite: a current production build (bun run build) — the suite runs
# against exactly what would be shipped.
#
# Usage: bash scripts/run-e2e-isolated.sh [logfile]
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

BASE=http://localhost:3200
DIR=e2e-test
LOG="$DIR/server.log"
PID=""

cleanup() {
  if [ -n "$PID" ]; then kill "$PID" 2>/dev/null; wait "$PID" 2>/dev/null; fi
  rm -rf "$DIR"
}
trap cleanup EXIT

prisma_cli() {
  if [ -x node_modules/.bin/prisma ]; then node node_modules/.bin/prisma "$@"; else bunx prisma "$@"; fi
}

echo "=== E2E on a disposable database ==="
rm -rf "$DIR"
mkdir -p "$DIR"

echo "--- 1. fresh schema (throwaway db) ---"
DATABASE_URL="file:$ROOT/$DIR/custom.db" prisma_cli db push --skip-generate >/dev/null 2>&1 || { echo "db push failed"; exit 1; }

echo "--- 2. mark it as a disposable test database ---"
DATABASE_URL="file:$ROOT/$DIR/custom.db" node scripts/reset-test-database.mjs --mark >/dev/null || { echo "marking failed"; exit 1; }

echo "--- 3. standalone server on :3200 (own disposable storage) ---"
SECRET=$(node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))")
NODE_ENV=production PORT=3200 HOSTNAME=127.0.0.1 \
  DATABASE_URL="file:$ROOT/$DIR/custom.db" NEXTAUTH_SECRET="$SECRET" \
  SFG_STORAGE_DIR="$ROOT/$DIR/storage" \
  node .next/standalone/server.js > "$LOG" 2>&1 &
PID=$!
up=0
for i in $(seq 1 40); do
  sleep 1
  code=$(curl -s -o /dev/null -w "%{http_code}" --max-time 2 "$BASE/api/setup" 2>/dev/null)
  if [ "$code" = "200" ]; then echo "server up after ${i}s"; up=1; break; fi
done
if [ "$up" != "1" ]; then echo "SERVER FAILED TO START"; tail -5 "$LOG"; exit 1; fi

echo "--- 4. E2E suite (wizard bootstrap + guard + tie-outs) ---"
BASE="$BASE" node scripts/verify-sfg-e2e.mjs
RC=$?

echo "--- 5. discard ---"
kill "$PID" 2>/dev/null; wait "$PID" 2>/dev/null; PID=""
rm -rf "$DIR"
echo "disposable database discarded"
exit $RC
