#!/bin/bash
# SFG — prove that the destructive test-database reset FAILS SAFELY.
#
# scripts/reset-test-database.mjs demands three things before it deletes
# anything: an explicit DATABASE_URL, a marker table that identifies the
# database as a disposable test database (bound to that exact file's path),
# and the --confirm-destroy-everything flag. This script exercises every
# refusal path and the one legitimate path against throwaway databases in a
# temporary directory that is deleted afterwards. Nothing in the repository
# is ever touched — the "real book" case runs against a COPY.
#
# Usage: bash scripts/verify-reset-safety.sh
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

WORK="$(mktemp -d /tmp/sfg-reset-safety.XXXXXX)"
trap 'rm -rf "$WORK"' EXIT

PASS=0
FAIL=0

prisma_cli() {
  if [ -x node_modules/.bin/prisma ]; then node node_modules/.bin/prisma "$@"; else bunx prisma "$@"; fi
}

# check <name> <expected-exit> <expected-output-substring> <output-file> <actual-exit>
check() {
  local name="$1" wantrc="$2" want="$3" out="$4" rc="$5"
  if [ "$rc" = "$wantrc" ] && grep -q "$want" "$out"; then
    PASS=$((PASS + 1))
    echo "  PASS  $name"
  else
    FAIL=$((FAIL + 1))
    echo "  FAIL  $name — exit $rc (wanted $wantrc), output must contain: $want"
    sed 's/^/        | /' "$out" | head -10
  fi
}

seed() { # <dbfile> — give a throwaway DB a couple of business rows
  DATABASE_URL="file:$1" node --input-type=module -e "
import { PrismaClient } from '@prisma/client'
const db = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL })
await db.customer.create({ data: { code: 'SAFETY-1', name: 'Reset Safety Customer', type: 'LOCAL' } })
await db.exchangeRate.create({ data: { date: new Date(), rateBp: 154200, source: 'MANUAL' } })
await db.\$disconnect()
" >/dev/null 2>&1
}

count_rows() { # <dbfile> — print "<customers> <rates>"
  DATABASE_URL="file:$1" node --input-type=module -e "
import { PrismaClient } from '@prisma/client'
const db = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL })
const c = await db.customer.count()
const r = await db.exchangeRate.count()
console.log(c + ' ' + r)
await db.\$disconnect()
" 2>/dev/null
}

RESET="node $ROOT/scripts/reset-test-database.mjs"
FLAG="--confirm-destroy-everything"

echo "=== reset-safety: the destructive reset must refuse everything it should ==="
echo "work directory (deleted on exit): $WORK"
echo ""

# ---- 1. no DATABASE_URL at all → refuse before anything else ----
env -u DATABASE_URL $RESET $FLAG >"$WORK/1.txt" 2>&1
check "no DATABASE_URL → refused" 1 "REFUSED — DATABASE_URL is not set" "$WORK/1.txt" $?

# ---- 2. fresh throwaway DB, NO flag → refuse ----
DATABASE_URL="file:$WORK/throwaway.db" prisma_cli db push --skip-generate >/dev/null 2>&1
DATABASE_URL="file:$WORK/throwaway.db" $RESET >"$WORK/2.txt" 2>&1
check "unmarked DB without flag → refused" 1 "REFUSED — no confirmation flag" "$WORK/2.txt" $?

# ---- 3. fresh throwaway DB, WITH flag but unmarked → refuse ----
DATABASE_URL="file:$WORK/throwaway.db" $RESET $FLAG >"$WORK/3.txt" 2>&1
check "unmarked DB with flag → refused (flag alone is not enough)" 1 "does not identify itself as a disposable test" "$WORK/3.txt" $?

# ---- 4. a COPY of the real live book, WITH flag → refuse ----
# (The reset is never pointed at db/custom.db itself — only at this copy.)
if [ -f "$ROOT/db/custom.db" ]; then
  cp "$ROOT/db/custom.db" "$WORK/real-book-copy.db"
  echo "-- using a byte copy of the real book ($ROOT/db/custom.db) as the target"
else
  DATABASE_URL="file:$WORK/real-book-copy.db" prisma_cli db push --skip-generate >/dev/null 2>&1
  echo "-- no db/custom.db in this checkout; using an unmarked book database instead"
fi
DATABASE_URL="file:$WORK/real-book-copy.db" $RESET $FLAG >"$WORK/4.txt" 2>&1
check "copy of the REAL book with flag → refused" 1 "does not identify itself as a disposable test" "$WORK/4.txt" $?
if cmp -s "$ROOT/db/custom.db" "$WORK/real-book-copy.db" 2>/dev/null; then
  echo "        (and the real book is byte-identical to its untouched copy)"
fi

# ---- 5. --mark the throwaway → identified ----
DATABASE_URL="file:$WORK/throwaway.db" $RESET --mark >"$WORK/5.txt" 2>&1
check "--mark identifies the throwaway as disposable" 0 "MARKED as a DISPOSABLE TEST database" "$WORK/5.txt" $?

# ---- 6. marked + seeded + flag → the one legitimate path ----
seed "$WORK/throwaway.db"
echo "-- seeded the marked throwaway: $(count_rows "$WORK/throwaway.db") (customers rates)"
DATABASE_URL="file:$WORK/throwaway.db" $RESET $FLAG >"$WORK/6.txt" 2>&1
check "marked throwaway with flag → reset proceeds" 0 "DELETED:" "$WORK/6.txt" $?
ROWS_AFTER=$(count_rows "$WORK/throwaway.db")
if [ "$ROWS_AFTER" = "0 0" ]; then
  PASS=$((PASS + 1))
  echo "  PASS  seeded rows are gone after the reset (customers rates = 0 0)"
else
  FAIL=$((FAIL + 1))
  echo "  FAIL  seeded rows are gone after the reset — got: $ROWS_AFTER"
fi

# ---- 7. marked file MOVED to another path, WITH flag → refuse ----
cp "$WORK/throwaway.db" "$WORK/moved-elsewhere.db"
DATABASE_URL="file:$WORK/moved-elsewhere.db" $RESET $FLAG >"$WORK/7.txt" 2>&1
check "marker from a different file → refused (path-bound)" 1 "marker was written for a different database file" "$WORK/7.txt" $?

echo ""
echo "RESULT: $PASS passed, $FAIL failed"
[ "$FAIL" = "0" ]
