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
// SAFEGUARDS — all three must hold before a single row is deleted:
//   1. DATABASE_URL must be set explicitly, so the target is never guessed
//      from a .env default.
//   2. The database must IDENTIFY ITSELF as a disposable test database: a
//      marker table written by `--mark` on exactly that database file. A
//      confirmation flag alone is NEVER enough — pointing this script at
//      the real book fails safely even WITH the flag, because a real book
//      carries no marker. The marker is also bound to the database file's
//      absolute path, so a marker from one file can never authorize
//      deleting a different one.
//   3. The explicit flag:  --confirm-destroy-everything
//
// Usage (two deliberate steps — that is the point):
//   DATABASE_URL=file:/abs/path/throwaway.db node scripts/reset-test-database.mjs --mark
//   DATABASE_URL=file:/abs/path/throwaway.db node scripts/reset-test-database.mjs --confirm-destroy-everything
//
// See scripts/verify-reset-safety.sh — it proves the refusals (fresh DB,
// real-book copy, moved marker) and the one legitimate path, end to end.
import { rm, mkdir, readdir } from 'node:fs/promises'
import path from 'node:path'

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
// datasourceUrl pins Prisma to exactly the file named above — never a .env
// default that the client library may have auto-loaded.
const db = new PrismaClient({ datasourceUrl: dbUrl })

// ---------------- --mark: identify a database as disposable ----------------
// Non-destructive. Writes a single-row marker table into exactly this
// database file, recording the file's absolute path. This is the ONLY way a
// database becomes eligible for the destructive reset below.
if (marking) {
  if (confirmed) {
    console.log('REFUSED — --mark never deletes anything; do not combine it with ' + CONFIRM_FLAG)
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
console.log('document files in db/storage. It keeps only the administrator, settings,')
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

// orphaned document files: the records are gone, so the files must go too
const storageDir = path.join(process.cwd(), 'db', 'storage')
let filesRemoved = 0
try {
  const entriesList = await readdir(storageDir)
  if (entriesList.length > 0) {
    await rm(storageDir, { recursive: true })
    await mkdir(storageDir, { recursive: true })
    filesRemoved = entriesList.length
  }
} catch {
  // no storage directory — nothing to clean
}
console.log(`document files removed from db/storage: ${filesRemoved}`)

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
console.log('users:', JSON.stringify((await db.user.findMany({ select: { email: true, name: true, role: true } })).map((u) => ({ ...u, email: u.email.replace(/^[^@]+/, (m) => m.slice(0, 1) + '***') }))))

await db.$disconnect()
