#!/bin/bash
# SFG sandbox helper — run the full clean-install verification cycle in ONE
# shell invocation (the sandbox kills background processes when a command
# ends, so the standalone server and its checks must share one call).
#
# Usage: bash scripts/run-clean-install-phases.sh
set -uo pipefail
cd /home/z/my-project

BASE=http://localhost:3100
DB=clean-test/custom.db
SECRET_FILE=clean-test/.secret
LOG=clean-test/server.log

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
    DATABASE_URL="file:/home/z/my-project/$DB" \
    NEXTAUTH_SECRET="$(cat $SECRET_FILE)" \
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
[ -s "$SECRET_FILE" ] || python3 -c "import secrets; print(secrets.token_urlsafe(32))" > "$SECRET_FILE"
rm -f "$DB"
DATABASE_URL="file:/home/z/my-project/$DB" bunx prisma db push --skip-generate >/dev/null 2>&1 || { echo "db push failed"; exit 1; }
echo "db ready"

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
