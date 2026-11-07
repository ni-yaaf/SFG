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
// SAFEGUARDS:
//   1. Refuses to run without the explicit flag:  --confirm-destroy-everything
//   2. Prints the database it will operate on (resolve DATABASE_URL first!)
//      and a summary of what exists there, then requires the flag.
//
// Usage:
//   DATABASE_URL=file:/path/to/throwaway.db node scripts/reset-test-database.mjs --confirm-destroy-everything
import { PrismaClient } from '@prisma/client'
import { rm, mkdir, readdir } from 'node:fs/promises'
import path from 'node:path'

const CONFIRM_FLAG = '--confirm-destroy-everything'
const confirmed = process.argv.includes(CONFIRM_FLAG)
const dbUrl = process.env.DATABASE_URL ?? '(default from .env)'
const db = new PrismaClient()

const counts = {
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

console.log('================================================================')
console.log('SFG DESTRUCTIVE TEST-DATABASE RESET')
console.log('================================================================')
console.log(`database : ${dbUrl}`)
console.log(`currently: ${counts.journalEntry} journal entries, ${counts.transaction} transactions,`)
console.log(`           ${counts.customer} customers, ${counts.supplier} suppliers, ${counts.loan} loans,`)
console.log(`           ${counts.sale} sales, ${counts.document} documents`)
console.log('')
console.log('This will PERMANENTLY DELETE all of the above plus trips, inventory,')
console.log('shipments, rates, AI chats, audit history and ref counters, and the')
console.log('document files in db/storage. It keeps only the administrator, settings,')
console.log('chart of accounts, divisions and species.')
console.log('')

if (!confirmed) {
  console.log('REFUSED — no confirmation flag.')
  console.log(`If (and only if) this is a throwaway test database, re-run with:`)
  console.log(`  node scripts/reset-test-database.mjs ${CONFIRM_FLAG}`)
  console.log('')
  console.log('If this database holds REAL SFG records: do not run this script.')
  console.log('Use Settings → Backup to export first; that is the supported path.')
  process.exit(1)
}

console.log('Proceeding — confirmed destructive reset of the database above.')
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
console.log('users:', JSON.stringify(await db.user.findMany({ select: { email: true, name: true } })))

await db.$disconnect()
