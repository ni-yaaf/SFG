#!/bin/bash
# SFG — prove that the destructive test-database reset FAILS SAFELY.
#
# scripts/reset-test-database.mjs demands ALL of the following before it
# deletes anything:
#   1. an explicit DATABASE_URL,
#   2. a target inside a DESIGNATED disposable-test location (e2e-test/,
#      clean-test/ or the system temp dir) — the live book under db/ is
#      refused outright, symlinks are resolved, and the rule applies to
#      --mark and to the reset alike,
#   3. a marker table written by `--mark` on exactly that database file
#      WHILE THAT DATABASE WAS STILL EMPTY (--mark refuses any database
#      that already has rows — a byte copy of the real book can never be
#      marked), the marker bound to the file's absolute path,
#   4. the --confirm-destroy-everything flag.
#
# This script exercises every refusal path — including the strongest
# attacks: marking the real book itself, marking a byte copy of it, marking
# outside the designated locations, and a hand-forged perfect marker (correct
# value AND path) outside the designated locations — plus the one legitimate
# path. Everything runs against throwaway databases in a temporary directory
# that is deleted afterwards; the real book is only ever read (as a COPY that
# must be refused, and as a symlink target that must be refused), and a final
# byte-compare proves it never changed.
#
# Usage: bash scripts/verify-reset-safety.sh
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

WORK="$(mktemp -d /tmp/sfg-reset-safety.XXXXXX)"
PROBE1="$ROOT/mark-location-probe.db"
PROBE2="$ROOT/forged-marker-probe.db"
trap 'rm -rf "$WORK" "$PROBE1" "$PROBE2"' EXIT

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

forge_marker() { # <dbfile> — hand-write a PERFECT marker (correct value AND path),
  # as an attacker with direct sqlite access could. Proves the location rule
  # holds even against a forged marker.
  DATABASE_URL="file:$1" FORGE_PATH="$1" node --input-type=module -e '
import { PrismaClient } from "@prisma/client"
const db = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL })
await db.$executeRawUnsafe("CREATE TABLE IF NOT EXISTS \"SfgDisposableTestDb\" (id INTEGER PRIMARY KEY CHECK (id = 1), marker TEXT NOT NULL, dbPath TEXT NOT NULL, markedAt TEXT NOT NULL)")
await db.$executeRawUnsafe("INSERT OR REPLACE INTO \"SfgDisposableTestDb\" (id, marker, dbPath, markedAt) VALUES (1, ?, ?, ?)", "sfg-disposable-test-database", process.env.FORGE_PATH, new Date().toISOString())
const row = await db.$queryRawUnsafe("SELECT marker, dbPath FROM \"SfgDisposableTestDb\" WHERE id = 1")
console.log("forged marker read back:", JSON.stringify(row))
await db.$disconnect()
'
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

# ---- 8. --mark on the REAL book itself → refuse (the live-book location) ----
DATABASE_URL="file:$ROOT/db/custom.db" $RESET --mark >"$WORK/8.txt" 2>&1
check "--mark on the REAL book itself → refused (live book can never be marked)" 1 "live book location" "$WORK/8.txt" $?

# ---- 9. --mark on the byte COPY of the real book → refuse (not empty) ----
# (This is the loophole this suite exists to catch: mark-the-copy-then-reset.
#  The copy lives in a DESIGNATED location — and is still refused, because a
#  database that already has rows can never be marked.)
if [ ! -f "$ROOT/db/custom.db" ]; then seed "$WORK/real-book-copy.db"; fi # fallback: stand-in data
DATABASE_URL="file:$WORK/real-book-copy.db" $RESET --mark >"$WORK/9.txt" 2>&1
check "--mark on the byte copy of the REAL book → refused (has data, can never be marked)" 1 "can never be marked" "$WORK/9.txt" $?

# ---- 10. --mark on a fresh EMPTY DB outside the designated locations → refuse ----
rm -f "$PROBE1"
DATABASE_URL="file:$PROBE1" prisma_cli db push --skip-generate >/dev/null 2>&1
DATABASE_URL="file:$PROBE1" $RESET --mark >"$WORK/10.txt" 2>&1
check "--mark on a fresh empty DB outside the designated locations → refused" 1 "not in a designated disposable-test location" "$WORK/10.txt" $?

# ---- 11. hand-forged perfect marker outside the designated locations ----
# (correct marker value AND correct path, written directly via sqlite — the
#  strongest attack on the marker system. Written and read back first, so the
#  refusal in 12 proves the LOCATION rule stopped it, not a malformed marker.)
rm -f "$PROBE2"
DATABASE_URL="file:$PROBE2" prisma_cli db push --skip-generate >/dev/null 2>&1
forge_marker "$PROBE2" >"$WORK/11.txt" 2>&1
check "hand-forged marker (value + path correct) written into the probe" 0 "sfg-disposable-test-database" "$WORK/11.txt" $?

# ---- 12. forged marker + flag, outside the designated locations → refuse ----
DATABASE_URL="file:$PROBE2" $RESET $FLAG >"$WORK/12.txt" 2>&1
check "forged marker + flag, outside designated locations → refused" 1 "not in a designated disposable-test location" "$WORK/12.txt" $?

# ---- 13. --mark via a SYMLINK aimed at the real book → refuse ----
# (the symlink lives in a designated temp location; the real path does not)
if [ -f "$ROOT/db/custom.db" ]; then
  ln -sf "$ROOT/db/custom.db" "$WORK/symlink-to-real-book.db"
  DATABASE_URL="file:$WORK/symlink-to-real-book.db" $RESET --mark >"$WORK/13.txt" 2>&1
  check "--mark via a symlink aimed at the real book → refused (symlinks resolved)" 1 "live book location" "$WORK/13.txt" $?
  rm -f "$WORK/symlink-to-real-book.db"
fi

# ---- 14. the real book was never touched by any of the above ----
if [ -f "$ROOT/db/custom.db" ] && cmp -s "$ROOT/db/custom.db" "$WORK/real-book-copy.db"; then
  PASS=$((PASS + 1))
  echo "  PASS  the real book is byte-identical to its untouched copy (after everything)"
elif [ -f "$ROOT/db/custom.db" ]; then
  FAIL=$((FAIL + 1))
  echo "  FAIL  the real book CHANGED during the suite — this is a bug in the suite"
fi

echo ""
echo "RESULT: $PASS passed, $FAIL failed"
[ "$FAIL" = "0" ]
