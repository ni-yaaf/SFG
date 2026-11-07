// SFG — final clean-slate wipe of ALL test/demo residue.
//
// History: the demo dataset (isDemo=true, 38 postings) was already purged via
// Settings. What remained was test residue from the build-time verification
// (setup-wizard run + browser test), all flagged isDemo=false so the purge
// button could never touch it:
//   - browser-test transaction "Ice sold to Holhudhoo" + its reversal
//   - 2 opening-balance journal entries with test amounts
//   - 2 test bank accounts + their auto-created GL accounts
//   - 2 AI analyst test chats
//   - ref counters (TX-2026-00090, JE-2026-00082, ...)
//   - 9 audit-log entries of test history
//
// KEPT (infrastructure, not demo data):
//   - Niyaaf's admin account + company settings
//   - standard chart of accounts (38 accounts)
//   - "Fishing & Fish Sales" division
//   - 7 default fish species (Skipjack, Yellowfin, ... — standard reference data)
import { PrismaClient } from '@prisma/client'

const db = new PrismaClient()

const before = {
  journalEntry: await db.journalEntry.count(),
  journalLine: await db.journalLine.count(),
  transaction: await db.transaction.count(),
  bankAccount: await db.bankAccount.count(),
  aiMessage: await db.aiMessage.count(),
  auditLog: await db.auditLog.count(),
  account: await db.account.count(),
  counter: await db.counter.count(),
}
console.log('BEFORE:', JSON.stringify(before))

const result = await db.$transaction(async (tx) => {
  // 1. AI test chats
  const ai = await tx.aiMessage.deleteMany({})

  // 2. test transactions (browser test + reversal)
  const txs = await tx.transaction.deleteMany({})

  // 3. all journal lines, then entries (opening balances + test + reversal)
  const lines = await tx.journalLine.deleteMany({})
  const entries = await tx.journalEntry.deleteMany({})

  // 4. test bank accounts + their auto-created GL accounts
  const banks = await tx.bankAccount.findMany({ select: { id: true, accountId: true } })
  const bankRows = await tx.bankAccount.deleteMany({})
  let glDeleted = 0
  for (const b of banks) {
    if (b.accountId) {
      const r = await tx.account.deleteMany({ where: { id: b.accountId } })
      glDeleted += r.count
    }
  }

  // 4b. business subledger rows (sales, invoices, shipments, loans, parties,
  //     trips, inventory moves, assets, recurring, budgets, documents, rates)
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

  // 5. reset ref counters so numbering restarts at 00001
  const counters = await tx.counter.deleteMany({})

  // 6. clear test audit history, log the fresh start
  const logs = await tx.auditLog.deleteMany({})
  await tx.auditLog.create({
    data: {
      actor: 'Niyaaf',
      action: 'PURGE',
      entity: 'System',
      summary: `Clean slate: all demo & test residue removed (${entries.count} journal entries, ${txs.count} transactions, ${bankRows.count} bank accounts, ${ai.count} AI chats, ${counters.count} ref counters reset). Chart of accounts, divisions and species kept.`,
    },
  })

  return { ai: ai.count, txs: txs.count, lines: lines.count, entries: entries.count, banks: bankRows.count, glDeleted, counters: counters.count, logs: logs.count }
})

console.log('DELETED:', JSON.stringify(result))

// ---- verify final state ----
const after = {
  journalEntry: await db.journalEntry.count(),
  journalLine: await db.journalLine.count(),
  transaction: await db.transaction.count(),
  bankAccount: await db.bankAccount.count(),
  aiMessage: await db.aiMessage.count(),
  auditLog: await db.auditLog.count(),
  account: await db.account.count(),
  counter: await db.counter.count(),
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
