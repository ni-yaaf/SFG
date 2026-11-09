// SFG — DESTRUCTIVE test-database reset.
//
// ⚠ This is NOT a "cleanup" tool. It deletes EVERY business record in the
//   database it is pointed at: all transactions, journal entries and lines,
//   bank accounts, customers and suppliers, fishing trips and catches,
//   inventory, loans and payments, sales, invoices, shipments, exchange
//   rates, documents (records AND files), AI chats, audit history and ref
//   counters. Kept: the administrator account, settings, chart of accounts,
//   divisions, fish species.
//
//   NEVER run it against a database that contains real Saimaa Family Group
//   records. Its only legitimate use is resetting a THROWAWAY database used
//   for development or testing. If the book has real data, take a backup
//   export (Settings → Backup) first — that is the supported path.
//
// SAFEGUARDS — before a single row is deleted, ALL of these must hold:
//   1. DATABASE_URL must be set explicitly, so the target is never guessed
//      from a .env default.
//   2. The target must live in a DESIGNATED disposable-test location:
//      <root>/e2e-test/, <root>/clean-test/ or the system temp directory.
//      Everything else — most importantly the live book under <root>/db/ —
//      is refused outright, for --mark and for the reset alike. There is no
//      flag, marker or flag combination that can override this: the tool is
//      deliberately unpointable at anything that is not a throwaway.
//   3. The database must IDENTIFY ITSELF as a disposable test database: a
//      marker table written by `--mark` on exactly that database file, while
//      that database was still EMPTY (--mark refuses any database that
//      already has a single row — so a copy of the real book can never be
//      marked, no matter where it is placed). The marker is also bound to
//      the file's absolute path, so a marker from one file can never
//      authorize deleting a different one.
//   4. The explicit flag:  --confirm-destroy-everything
//   5. Document FILES are only removed from a storage directory that can be
//      VERIFIED to sit inside the SAME designated disposable-test
//      environment as the target database (SFG_STORAGE_DIR if given — that
//      is what the app server itself uses — else the conventional
//      <db-dir>/storage). The production store under db/ is never touched,
//      and neither is any location that cannot be positively verified:
//      unverifiable means the files are left exactly as they are. Symlinks
//      are resolved, so a "storage" link aimed at the production store is
//      refused too. See the storage-isolation checks in verify-reset-safety.sh.
//
// Usage (three deliberate steps — that is the point):
//   # 1. create a fresh, EMPTY throwaway database inside a designated location:
//   DATABASE_URL=file:/tmp/sfg-throwaway.db prisma db push --skip-generate
//   # 2. identify it as disposable (only possible while it is still empty):
//   DATABASE_URL=file:/tmp/sfg-throwaway.db node scripts/reset-test-database.mjs --mark
//   # 3. when you are done with it:
//   DATABASE_URL=file:/tmp/sfg-throwaway.db node scripts/reset-test-database.mjs --confirm-destroy-everything
//
// See scripts/verify-reset-safety.sh — it proves every refusal path (fresh
// DB, real-book copy, the real book itself, a marked-then-copied book, a
// hand-forged marker, a symlink aimed at the real book) and the one
// legitimate path, end to end.
import { rm, mkdir, readdir } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

// Whether DATABASE_URL was EXPLICITLY provided must be captured BEFORE
// importing @prisma/client: that import auto-loads .env into process.env, so
// checking later would silently accept the .env default — which typically
// points at the real book. Hence the dynamic import further down.
const EXPLICIT_DB_URL = process.env.DATABASE_URL

const CONFIRM_FLAG = '--confirm-destroy-everything'
const MARK_FLAG = '--mark'
const MARKER_TABLE = 'SfgDisposableTestDb'
const MARKER_VALUE = 'sfg-disposable-test-database'
const confirmed = process.argv.includes(CONFIRM_FLAG)
const marking = process.argv.includes(MARK_FLAG)

if (!EXPLICIT_DB_URL) {
  console.log('REFUSED — DATABASE_URL is not set.')
  console.log('The target database must be named explicitly (an unset value would')
  console.log('fall back to the .env default, which usually points at the real')
  console.log('book). Re-run with:')
  console.log('  DATABASE_URL=file:/abs/path/to/throwaway.db node scripts/reset-test-database.mjs ...')
  process.exit(1)
}

const { PrismaClient } = await import('@prisma/client')

// Resolve the SQLite file path ONCE, the same way for --mark and for the
// reset, so the path recorded in a marker always matches this resolution.
function resolveDbPath(raw) {
  const p = String(raw).replace(/^file:/, '').replace(/\?.*$/, '')
  if (path.isAbsolute(p)) return path.normalize(p)
  // Prisma resolves relative SQLite paths against the schema directory
  return path.normalize(path.join(process.cwd(), 'prisma', p))
}
const dbUrl = EXPLICIT_DB_URL
const dbPath = resolveDbPath(dbUrl)

// ---- location enforcement: designated disposable-test locations only -----
// Applies to --mark AND to the destructive reset alike, and to the literal
// path AND its symlink-resolved real path (a symlink from a designated
// directory aimed at the real book is still refused). This closes the
// "just --mark the real book first" loophole: a database outside these
// directories can neither be marked nor reset, with any combination of flags.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const LIVE_BOOK_DIR = path.join(ROOT, 'db')
const DESIGNATED_DIRS = [
  path.join(ROOT, 'e2e-test'), // scripts/run-e2e-isolated.sh throwaway workspace
  path.join(ROOT, 'clean-test'), // scripts/run-clean-install-phases.sh throwaway workspace
  os.tmpdir(), // one-shot harnesses (scripts/verify-reset-safety.sh, mktemp -d)
]
const within = (dir, p) => {
  const d = path.resolve(dir)
  const f = path.resolve(p)
  return f === d || f.startsWith(d + path.sep)
}
let realDbPath = dbPath
try {
  realDbPath = realpathSync(dbPath)
} catch {
  // file does not exist yet (e.g. --mark on a not-yet-pushed path) — the
  // literal path is checked instead
}

if (within(LIVE_BOOK_DIR, dbPath) || within(LIVE_BOOK_DIR, realDbPath)) {
  console.log(`REFUSED — ${dbPath} is the live book location (${LIVE_BOOK_DIR}).`)
  console.log('The real SFG database can NEVER be marked or reset by this script —')
  console.log('not with --mark, not with ' + CONFIRM_FLAG + ', not with any combination')
  console.log('of flags, and not through a symlink either. If you need to empty the')
  console.log('real book, export a backup first (Settings → Backup) and reconsider.')
  process.exit(1)
}
if (!DESIGNATED_DIRS.some((d) => within(d, dbPath)) || !DESIGNATED_DIRS.some((d) => within(d, realDbPath))) {
  console.log(`REFUSED — ${dbPath} is not in a designated disposable-test location.`)
  console.log('--mark and the destructive reset only operate on databases inside:')
  for (const d of DESIGNATED_DIRS) console.log(`  ${d}${path.sep}`)
  console.log('There is deliberately no way to point this tool at any other database,')
  console.log('so neither a typo nor a wrong DATABASE_URL nor a hand-forged marker can')
  console.log('ever reach the real book. If you need a fresh throwaway, create it with')
  console.log('`prisma db push` inside one of the directories above.')
  process.exit(1)
}

// datasourceUrl pins Prisma to exactly the file named above — never a .env
// default that the client library may have auto-loaded.
const db = new PrismaClient({ datasourceUrl: dbUrl })

// ---------------- --mark: identify a database as disposable ----------------
// Non-destructive, but heavily restricted (this is where the old version had
// a loophole — it would mark ANY database, including a copy of the real
// book). Two rules now apply:
//   a) the location rules above (designated test directories only, never
//      db/, never outside the allowlist — checked before anything is read);
//   b) the database must STILL BE EMPTY: not a single row in any table.
//      A byte copy of the real book — which holds the account, settings,
//      chart of accounts, rates and audit history — therefore can never be
//      marked, even inside a designated directory, even by hand.
if (marking) {
  if (confirmed) {
    console.log('REFUSED — --mark never deletes anything; do not combine it with ' + CONFIRM_FLAG)
    process.exit(1)
  }

  // Already marked for exactly this file? Idempotent — nothing to do.
  let existing = null
  try {
    const rows = await db.$queryRawUnsafe(`SELECT marker, dbPath, markedAt FROM "${MARKER_TABLE}" WHERE id = 1`)
    if (Array.isArray(rows) && rows.length === 1) existing = rows[0]
  } catch {
    existing = null
  }
  if (existing && existing.marker === MARKER_VALUE && path.resolve(String(existing.dbPath)) === path.resolve(dbPath)) {
    console.log('Already marked as a DISPOSABLE TEST database — nothing to do:')
    console.log(`  file : ${dbPath}`)
    console.log(`  at   : ${existing.markedAt}`)
    await db.$disconnect()
    process.exit(0)
  }

  // Emptiness check: a database may only be marked while it has NO data.
  const tables = await db
    .$queryRawUnsafe(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> '${MARKER_TABLE}' AND name <> '_prisma_migrations'`)
    .then((rows) => rows.map((r) => String(r.name)).filter((n) => /^[A-Za-z0-9_]+$/.test(n)))
  const nonEmpty = []
  for (const t of tables) {
    const c = Number((await db.$queryRawUnsafe(`SELECT count(*) AS c FROM "${t}"`))[0]?.c ?? 0)
    if (c > 0) nonEmpty.push(`${t} (${c} rows)`)
  }
  if (nonEmpty.length > 0) {
    console.log('REFUSED — this database is not empty, so it can never be marked.')
    console.log('Only a database with NO rows in ANY table can be identified as')
    console.log('disposable. That is deliberate: a byte copy of the real book — or any')
    console.log('database that already holds records — must never become resettable,')
    console.log('even inside a designated test directory, even with every flag given.')
    console.log('tables that already hold rows:')
    for (const t of nonEmpty.slice(0, 8)) console.log(`  ${t}`)
    if (nonEmpty.length > 8) console.log(`  … and ${nonEmpty.length - 8} more`)
    console.log('If this is genuinely a throwaway, recreate it fresh (prisma db push)')
    console.log('and mark the fresh, empty database instead.')
    await db.$disconnect()
    process.exit(1)
  }

  await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "${MARKER_TABLE}" (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    marker TEXT NOT NULL,
    dbPath TEXT NOT NULL,
    markedAt TEXT NOT NULL
  )`)
  await db.$executeRawUnsafe(`DELETE FROM "${MARKER_TABLE}"`)
  await db.$executeRawUnsafe(
    `INSERT INTO "${MARKER_TABLE}" (id, marker, dbPath, markedAt) VALUES (1, ?, ?, ?)`,
    MARKER_VALUE, dbPath, new Date().toISOString(),
  )
  console.log('MARKED as a DISPOSABLE TEST database:')
  console.log(`  file : ${dbPath}`)
  console.log(`  at   : ${new Date().toISOString()}`)
  console.log('Only this exact file may now be reset with ' + CONFIRM_FLAG + '.')
  console.log('If this file holds anything you care about, delete the marker table')
  console.log(`("${MARKER_TABLE}") right now.`)
  await db.$disconnect()
  process.exit(0)
}

// ---------------- read the marker (if any) ----------------
let markerRow = null
try {
  const rows = await db.$queryRawUnsafe(`SELECT marker, dbPath, markedAt FROM "${MARKER_TABLE}" WHERE id = 1`)
  if (Array.isArray(rows) && rows.length === 1) markerRow = rows[0]
} catch {
  markerRow = null // no marker table — not identified as disposable
}
const identified = markerRow?.marker === MARKER_VALUE
const pathMatches = identified && path.resolve(String(markerRow.dbPath)) === path.resolve(dbPath)

// Read-only inventory of the target (for the refusal summary). If the file is
// missing or has no schema, that is another reason to refuse — never a crash.
let counts = null
try {
  counts = {
    journalEntry: await db.journalEntry.count(),
    journalLine: await db.journalLine.count(),
    transaction: await db.transaction.count(),
    bankAccount: await db.bankAccount.count(),
    customer: await db.customer.count(),
    supplier: await db.supplier.count(),
    loan: await db.loan.count(),
    sale: await db.sale.count(),
    shipment: await db.shipment.count(),
    exchangeRate: await db.exchangeRate.count(),
    document: await db.document.count(),
    auditLog: await db.auditLog.count(),
  }
} catch {
  counts = null
}
if (!counts) {
  console.log('================================================================')
  console.log('SFG DESTRUCTIVE TEST-DATABASE RESET')
  console.log('================================================================')
  console.log(`database : ${dbUrl}`)
  console.log(`file     : ${dbPath}`)
  console.log('REFUSED — the database cannot be read (missing file or no schema).')
  console.log('Nothing was deleted. Check the DATABASE_URL you passed.')
  await db.$disconnect().catch(() => {})
  process.exit(1)
}

console.log('================================================================')
console.log('SFG DESTRUCTIVE TEST-DATABASE RESET')
console.log('================================================================')
console.log(`database : ${dbUrl}`)
console.log(`file     : ${dbPath}`)
console.log(`marker   : ${markerRow ? `${MARKER_VALUE} @ ${markerRow.dbPath} (${markerRow.markedAt})` : 'ABSENT — this database does not identify itself as disposable'}`)
console.log(`currently: ${counts.journalEntry} journal entries, ${counts.transaction} transactions,`)
console.log(`           ${counts.customer} customers, ${counts.supplier} suppliers, ${counts.loan} loans,`)
console.log(`           ${counts.sale} sales, ${counts.document} documents`)
console.log('')
console.log('This will PERMANENTLY DELETE all of the above plus trips, inventory,')
console.log('shipments, rates, AI chats, audit history and ref counters, and the')
console.log('document files in this database\'s own DISPOSABLE storage directory —')
console.log('only if that directory verifiably belongs to the same test environment')
console.log('as the database. The production document store (db/storage) is NEVER')
console.log('touched by this script. It keeps only the administrator, settings,')
console.log('chart of accounts, divisions and species.')
console.log('')

if (!confirmed || !identified || !pathMatches) {
  if (!confirmed) console.log('REFUSED — no confirmation flag.')
  if (!identified) {
    console.log('REFUSED — this database does not identify itself as a disposable test')
    console.log('database (no marker table). The confirmation flag alone is not enough:')
    console.log('a real book must be unresettable even when the flag is passed.')
  }
  if (identified && !pathMatches) {
    console.log(`REFUSED — the marker was written for a different database file:`)
    console.log(`  marker says : ${markerRow.dbPath}`)
    console.log(`  this file is: ${dbPath}`)
  }
  console.log('')
  console.log('If (and only if) this is a throwaway test database, identify it first:')
  console.log(`  DATABASE_URL=${dbUrl} node scripts/reset-test-database.mjs --mark`)
  console.log(`then re-run with:  node scripts/reset-test-database.mjs ${CONFIRM_FLAG}`)
  console.log('')
  console.log('If this database holds REAL SFG records: do not run this script.')
  console.log('Use Settings → Backup to export first; that is the supported path.')
  process.exit(1)
}

console.log('Proceeding — the database identifies itself as disposable, the marker')
console.log('path matches this exact file, and the confirmation flag was given.')
const result = await db.$transaction(async (tx) => {
  // business subledger rows and postings — everything, unfiltered
  const ai = await tx.aiMessage.deleteMany({})
  const txs = await tx.transaction.deleteMany({})
  const lines = await tx.journalLine.deleteMany({})
  const entries = await tx.journalEntry.deleteMany({})
  const banks = await tx.bankAccount.findMany({ select: { id: true, accountId: true } })
  const bankRows = await tx.bankAccount.deleteMany({})
  let glDeleted = 0
  for (const b of banks) {
    if (b.accountId) {
      const r = await tx.account.deleteMany({ where: { id: b.accountId } })
      glDeleted += r.count
    }
  }
  const allocation = await tx.allocation.deleteMany({})
  const saleLines = await tx.saleLine.deleteMany({})
  const sales = await tx.sale.deleteMany({})
  const invoices = await tx.invoice.deleteMany({})
  const shipPay = await tx.shipmentPayment.deleteMany({})
  const shipLines = await tx.shipmentLine.deleteMany({})
  const shipments = await tx.shipment.deleteMany({})
  const loanPay = await tx.loanPayment.deleteMany({})
  const loanInst = await tx.loanInstallment.deleteMany({})
  const loans = await tx.loan.deleteMany({})
  const tripCatch = await tx.tripCatch.deleteMany({})
  const trips = await tx.fishingTrip.deleteMany({})
  const invMoves = await tx.inventoryMove.deleteMany({})
  const depRuns = await tx.depRun.deleteMany({})
  const maint = await tx.maintenanceLog.deleteMany({})
  const assets = await tx.asset.deleteMany({})
  const recRuns = await tx.recurringRun.deleteMany({})
  const recTx = await tx.recurringTx.deleteMany({})
  const budgets = await tx.budget.deleteMany({})
  const stmtLines = await tx.statementLine.deleteMany({})
  const recon = await tx.reconciliation.deleteMany({})
  const documents = await tx.document.deleteMany({})
  const customers = await tx.customer.deleteMany({})
  const suppliers = await tx.supplier.deleteMany({})
  const rates = await tx.exchangeRate.deleteMany({})
  const selfTests = await tx.selfTestRun.deleteMany({})

  // reset ref counters so numbering restarts at 00001
  const counters = await tx.counter.deleteMany({})

  // clear the reset history itself, then log the fresh start
  const logs = await tx.auditLog.deleteMany({})
  await tx.auditLog.create({
    data: {
      actor: 'reset-test-database',
      action: 'PURGE',
      entity: 'System',
      summary: `DESTRUCTIVE reset: all business records removed (${entries.count} journal entries, ${txs.count} transactions, ${bankRows.count} bank accounts, ${documents.count} documents, ${counters.count} ref counters reset). Chart of accounts, divisions and species kept.`,
    },
  })

  return {
    ai: ai.count, txs: txs.count, lines: lines.count, entries: entries.count,
    banks: bankRows.count, glDeleted, allocations: allocation.count,
    customers: customers.count, suppliers: suppliers.count, loans: loans.count,
    sales: sales.count, shipments: shipments.count, documents: documents.count,
    rates: rates.count, counters: counters.count, logs: logs.count,
  }
})
console.log('DELETED:', JSON.stringify(result))

// ---- orphaned document files: same-environment verification REQUIRED ----
// The document ROWS are gone, so their files would be orphans. But physical
// files are only removed from a storage directory that verifiably belongs
// to the SAME disposable-test environment as the database that was just
// reset — never from a global CWD-based path (the old behaviour deleted
// <cwd>/db/storage, i.e. the PRODUCTION store, after resetting a /tmp or
// e2e-test database; that is exactly what this block now makes impossible):
//   - the disposable environment of this database is: the project test
//     workspace containing it (e2e-test/, clean-test/), or — for a database
//     inside the system temp directory — its own private subdirectory
//     (a mktemp-style working dir). A database sitting directly in the temp
//     root has NO verifiable environment, so its file cleanup is skipped;
//   - the storage candidate is SFG_STORAGE_DIR if set (that is the directory
//     the app server itself was pointed at by run-e2e-isolated.sh /
//     run-clean-install-phases.sh, or by the operator), else the
//     conventional <db-dir>/storage;
//   - symlinks are resolved first: a "storage" link aimed anywhere outside
//     the environment — e.g. at db/storage — resolves outside and is refused;
//   - if anything fails verification, NO physical file is deleted. Orphaned
//     files in a throwaway directory are the safe failure mode; a deleted
//     production receipt is not.
const projectEnvDirs = [path.join(ROOT, 'e2e-test'), path.join(ROOT, 'clean-test')]
const tempRoot = path.resolve(os.tmpdir())
function disposableEnvDir(p) {
  for (const d of projectEnvDirs) if (within(d, p)) return d
  if (within(tempRoot, p)) {
    const dir = path.dirname(p)
    return dir === tempRoot ? null : dir // private subdirectory only, never the shared temp root itself
  }
  return null
}
const envDir = disposableEnvDir(realDbPath)
const storageOverride = (process.env.SFG_STORAGE_DIR ?? '').trim()
const storageCandidate = storageOverride
  ? path.resolve(storageOverride)
  : envDir
    ? path.join(path.dirname(realDbPath), 'storage')
    : null

let storageReal = null
if (storageCandidate) {
  try {
    storageReal = realpathSync(storageCandidate)
  } catch {
    storageReal = null // does not exist — nothing on disk to delete
  }
}

let filesRemoved = 0
if (!storageCandidate) {
  console.log(`document files: no disposable storage directory can be identified for a database at ${realDbPath} — NOTHING deleted (the production db/storage is never touched by this script)`)
} else if (!storageReal) {
  console.log(`document files: ${storageCandidate} does not exist — nothing to delete`)
} else if (within(LIVE_BOOK_DIR, storageReal)) {
  console.log(`REFUSED to delete document files: ${storageCandidate} resolves to the PRODUCTION document store (${storageReal}).`)
  console.log('No physical files were touched. Point SFG_STORAGE_DIR at the disposable')
  console.log('environment\'s own storage directory (e.g. e2e-test/storage) instead.')
} else if (!envDir || !within(envDir, storageReal) || storageReal === path.resolve(envDir)) {
  console.log(`REFUSED to delete document files: ${storageCandidate} (resolves to ${storageReal}) is not verifiably inside the same disposable-test environment as the database (${envDir ?? 'environment unverifiable'}).`)
  console.log('No physical files were touched — leaving files behind is the safe failure mode.')
} else {
  const entriesList = await readdir(storageReal)
  if (entriesList.length > 0) {
    await rm(storageReal, { recursive: true })
    await mkdir(storageReal, { recursive: true })
    filesRemoved = entriesList.length
    console.log(`document files removed from this environment's disposable storage directory ${storageReal}: ${filesRemoved}`)
  } else {
    console.log(`document files: disposable storage directory ${storageReal} was already empty`)
  }
}

// ---- verify final state ----
const after = {
  journalEntry: await db.journalEntry.count(),
  journalLine: await db.journalLine.count(),
  transaction: await db.transaction.count(),
  bankAccount: await db.bankAccount.count(),
  customer: await db.customer.count(),
  supplier: await db.supplier.count(),
  loan: await db.loan.count(),
  sale: await db.sale.count(),
  exchangeRate: await db.exchangeRate.count(),
  document: await db.document.count(),
  counter: await db.counter.count(),
  account: await db.account.count(),
  division: await db.division.count(),
  fishSpecies: await db.fishSpecies.count(),
  user: await db.user.count(),
  settings: await db.settings.count(),
}
console.log('AFTER:', JSON.stringify(after))

// trial balance must be trivially balanced (zero lines)
const tb = await db.journalLine.aggregate({ _sum: { debitCents: true, creditCents: true } })
console.log('TRIAL BALANCE: debit =', tb._sum.debitCents ?? 0, 'credit =', tb._sum.creditCents ?? 0)
console.log('users:', JSON.stringify((await db.user.findMany({ select: { email: true, name: true, role: true } })).map((u) => ({ ...u, email: u.email.replace(/^[^@]+/, (m) => m.slice(0, 1) + '***'), name: u.name.replace(/\S+/g, (w) => w.slice(0, 1) + '***') }))))

await db.$disconnect()
