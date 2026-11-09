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
# path. It also proves DOCUMENT-STORAGE ISOLATION: a sentinel file inside the
# real production store (db/storage) must survive every reset of a disposable
# test database — including when SFG_STORAGE_DIR deliberately aims at the
# production store, and through a symlink aimed at it — while a storage
# directory that verifiably belongs to the disposable environment IS cleaned.
# Everything runs against throwaway databases in a temporary directory that
# is deleted afterwards; the real book is only ever read (as a COPY that
# must be refused, and as a symlink target that must be refused), and a final
# byte-compare proves it never changed. The only file this suite ever creates
# outside its own work directory is the uniquely-named sentinel, which is
# removed again on exit.
#
# Usage: bash scripts/verify-reset-safety.sh
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

WORK="$(mktemp -d /tmp/sfg-reset-safety.XXXXXX)"
# Probe databases must live OUTSIDE the project root (this suite never
# creates or deletes files there) but ALSO outside every designated
# disposable-test location, so the location rules can be proven against
# them. They sit in a second throwaway directory this suite owns (unique
# mktemp name — it cannot pre-exist, and the exit trap only ever deletes
# directories it created itself).
OUTSIDE="$(mktemp -d "$ROOT/../sfg-reset-safety-outside.XXXXXX")"
PROBE1="$OUTSIDE/mark-location-probe.db"
PROBE2="$OUTSIDE/forged-marker-probe.db"

# Sentinel inside the REAL production document store (db/storage): proves
# that resetting a disposable test database never deletes production
# documents. Uniquely named (pid + nanoseconds); if that name somehow exists
# already, the suite refuses to run rather than touch it.
SUFX="$$-$(date +%s%N 2>/dev/null || date +%s)"
SENT_DIR="$ROOT/db/storage"
SENTINEL="$SENT_DIR/sentinel-$SUFX.txt"
SENT_CONTENT="production document sentinel $SUFX"
SENT_DIR_EXISTED=0
[ -d "$SENT_DIR" ] && SENT_DIR_EXISTED=1
cleanup() {
  rm -rf "$WORK" "$OUTSIDE"
  rm -f "$SENTINEL" 2>/dev/null
  # remove the storage dir too, but ONLY if this suite created it and it is empty
  if [ "$SENT_DIR_EXISTED" = "0" ] && [ -d "$SENT_DIR" ] && [ -z "$(ls -A "$SENT_DIR" 2>/dev/null)" ]; then
    rmdir "$SENT_DIR" 2>/dev/null
  fi
}
trap cleanup EXIT
if [ -e "$SENTINEL" ]; then
  echo "REFUSING TO RUN: $SENTINEL already exists — this suite never overwrites files."
  exit 1
fi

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
# (the probe lives in the suite's own throwaway directory OUTSIDE the project
#  root and outside every designated location — see the OUTSIDE= setup above)
DATABASE_URL="file:$PROBE1" prisma_cli db push --skip-generate >/dev/null 2>&1
DATABASE_URL="file:$PROBE1" $RESET --mark >"$WORK/10.txt" 2>&1
check "--mark on a fresh empty DB outside the designated locations → refused" 1 "not in a designated disposable-test location" "$WORK/10.txt" $?

# ---- 11. hand-forged perfect marker outside the designated locations ----
# (correct marker value AND correct path, written directly via sqlite — the
#  strongest attack on the marker system. Written and read back first, so the
#  refusal in 12 proves the LOCATION rule stopped it, not a malformed marker.)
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

# ---- 14. DOCUMENT-STORAGE ISOLATION: a disposable reset must NEVER touch
#          the production store (the round-8 script deleted <cwd>/db/storage
#          after resetting ANY database — production documents could vanish) ----
mkdir -p "$SENT_DIR"
printf '%s\n' "$SENT_CONTENT" > "$SENTINEL"
(cd "$SENT_DIR" && find . -type f | sort) > "$WORK/storage-listing-before.txt"
echo "-- sentinel planted in the REAL document store: $SENTINEL"
seed "$WORK/throwaway.db"
DATABASE_URL="file:$WORK/throwaway.db" $RESET $FLAG >"$WORK/14.txt" 2>&1
check "disposable reset, no SFG_STORAGE_DIR → proceeds" 0 "DELETED:" "$WORK/14.txt" $?
if [ -f "$SENTINEL" ] && [ "$(cat "$SENTINEL")" = "$SENT_CONTENT" ]; then
  PASS=$((PASS + 1))
  echo "  PASS  sentinel in the REAL db/storage survived a disposable reset (no SFG_STORAGE_DIR)"
else
  FAIL=$((FAIL + 1))
  echo "  FAIL  the sentinel in the REAL db/storage was damaged by a disposable reset"
fi

# ---- 15. SFG_STORAGE_DIR aimed at the PRODUCTION store → file deletion refused ----
seed "$WORK/throwaway.db"
SFG_STORAGE_DIR="$ROOT/db/storage" DATABASE_URL="file:$WORK/throwaway.db" $RESET $FLAG >"$WORK/15.txt" 2>&1
check "SFG_STORAGE_DIR=db/storage → reset proceeds, file deletion REFUSED" 0 "REFUSED to delete document files" "$WORK/15.txt" $?
if [ -f "$SENTINEL" ] && [ "$(cat "$SENTINEL")" = "$SENT_CONTENT" ]; then
  PASS=$((PASS + 1))
  echo "  PASS  sentinel survived a reset whose SFG_STORAGE_DIR aimed at the production store"
else
  FAIL=$((FAIL + 1))
  echo "  FAIL  the production document store was damaged through SFG_STORAGE_DIR"
fi

# ---- 16. a SYMLINKED storage directory aimed at the production store → refused ----
seed "$WORK/throwaway.db"
ln -sfn "$ROOT/db/storage" "$WORK/storage-link"
SFG_STORAGE_DIR="$WORK/storage-link" DATABASE_URL="file:$WORK/throwaway.db" $RESET $FLAG >"$WORK/16.txt" 2>&1
check "symlinked storage aimed at db/storage → file deletion REFUSED" 0 "REFUSED to delete document files" "$WORK/16.txt" $?
if [ -f "$SENTINEL" ] && [ "$(cat "$SENTINEL")" = "$SENT_CONTENT" ]; then
  PASS=$((PASS + 1))
  echo "  PASS  sentinel survived a reset through a symlinked storage directory"
else
  FAIL=$((FAIL + 1))
  echo "  FAIL  the production document store was damaged through a symlinked storage directory"
fi

# ---- 17. a storage directory VERIFIABLY inside the same environment IS cleaned ----
mkdir -p "$WORK/storage"
echo "throwaway-receipt" > "$WORK/storage/throwaway-receipt.pdf"
seed "$WORK/throwaway.db"
SFG_STORAGE_DIR="$WORK/storage" DATABASE_URL="file:$WORK/throwaway.db" $RESET $FLAG >"$WORK/17.txt" 2>&1
check "SFG_STORAGE_DIR inside the same environment → disposable files removed" 0 "document files removed" "$WORK/17.txt" $?
if [ ! -e "$WORK/storage/throwaway-receipt.pdf" ] && [ -d "$WORK/storage" ]; then
  PASS=$((PASS + 1))
  echo "  PASS  the verified disposable storage dir was emptied (and left in place)"
else
  FAIL=$((FAIL + 1))
  echo "  FAIL  the verified disposable storage dir was not cleaned"
fi
# … and the conventional <db-dir>/storage, with no SFG_STORAGE_DIR at all:
mkdir -p "$WORK/storage"
echo "throwaway-invoice" > "$WORK/storage/throwaway-invoice.pdf"
seed "$WORK/throwaway.db"
DATABASE_URL="file:$WORK/throwaway.db" $RESET $FLAG >"$WORK/17b.txt" 2>&1
check "conventional <db-dir>/storage (no SFG_STORAGE_DIR) → disposable files removed" 0 "document files removed" "$WORK/17b.txt" $?
if [ ! -e "$WORK/storage/throwaway-invoice.pdf" ]; then
  PASS=$((PASS + 1))
  echo "  PASS  the conventional disposable storage dir was emptied"
else
  FAIL=$((FAIL + 1))
  echo "  FAIL  the conventional disposable storage dir was not cleaned"
fi

# ---- 18. a database DIRECTLY in the temp root has NO verifiable environment ----
# (its directory IS the shared temp root, so no storage location can be
#  verified as belonging to it — the reset must refuse to delete any files)
ROOTDB="/tmp/sfg-reset-safety-rootdb-$SUFX.db"
ROOTSTORE="/tmp/sfg-reset-safety-rootstore-$SUFX"
DATABASE_URL="file:$ROOTDB" prisma_cli db push --skip-generate >/dev/null 2>&1
DATABASE_URL="file:$ROOTDB" $RESET --mark >"$WORK/18a.txt" 2>&1
check "DB directly in the temp root → still markable (designated, empty)" 0 "MARKED as a DISPOSABLE TEST database" "$WORK/18a.txt" $?
seed "$ROOTDB"
mkdir -p "$ROOTSTORE"
echo "keep-me" > "$ROOTSTORE/keep-me.txt"
SFG_STORAGE_DIR="$ROOTSTORE" DATABASE_URL="file:$ROOTDB" $RESET $FLAG >"$WORK/18b.txt" 2>&1
check "DB directly in the temp root → document-file deletion REFUSED (unverifiable)" 0 "REFUSED to delete document files" "$WORK/18b.txt" $?
if [ -f "$ROOTSTORE/keep-me.txt" ]; then
  PASS=$((PASS + 1))
  echo "  PASS  the storage of a temp-root DB was left untouched"
else
  FAIL=$((FAIL + 1))
  echo "  FAIL  files were deleted although the environment was unverifiable"
fi
rm -f "$ROOTDB"
rm -rf "$ROOTSTORE"

# ---- 19. the real book (and its document store) were never touched ----
if [ -f "$ROOT/db/custom.db" ] && cmp -s "$ROOT/db/custom.db" "$WORK/real-book-copy.db"; then
  PASS=$((PASS + 1))
  echo "  PASS  the real book is byte-identical to its untouched copy (after everything)"
elif [ -f "$ROOT/db/custom.db" ]; then
  FAIL=$((FAIL + 1))
  echo "  FAIL  the real book CHANGED during the suite — this is a bug in the suite"
fi
(cd "$SENT_DIR" 2>/dev/null && find . -type f | sort) > "$WORK/storage-listing-after.txt"
if cmp -s "$WORK/storage-listing-before.txt" "$WORK/storage-listing-after.txt"; then
  PASS=$((PASS + 1))
  echo "  PASS  the production db/storage listing is IDENTICAL before and after every storage check"
else
  FAIL=$((FAIL + 1))
  echo "  FAIL  the production db/storage listing changed — this is a bug in the suite"
fi

echo ""
echo "RESULT: $PASS passed, $FAIL failed"
[ "$FAIL" = "0" ]
