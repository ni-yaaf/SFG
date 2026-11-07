import { db } from '@/lib/db';
import { n } from '@/lib/bigmoney';
import { currentRate, fxToBaseNum } from '@/server/accounting/fx';
import { ensureSystemAccounts } from '@/server/accounting/coa';
import { createPostedJournal, reverseJournal } from '@/server/accounting/engine';

// SFG — FX operations: exchange-rate management, unrealized-FX revaluation of
// USD bank accounts, and the FX position report.
//
// Revaluation model (classic reverse-previous): posting a revaluation first
// reverses the account's previous revaluation entry (if any) — returning the
// book to raw historical rates — then books the full current difference
// between the USD holding's book value and its value at the latest rate.
// Revaluation lines carry NO fcCents (they are pure MVR adjustments), so the
// USD holding itself is never distorted by its own revaluation.

export interface RateRow {
  id: string;
  date: Date;
  rateBp: number;
  source: string;
}

export async function listRates(): Promise<RateRow[]> {
  const rows = await db.exchangeRate.findMany({ orderBy: { date: 'desc' }, take: 100 });
  return rows.map((r) => ({ id: r.id, date: r.date, rateBp: r.rateBp, source: r.source }));
}

export async function addRate(date: Date, rateBp: number, isDemo = false): Promise<RateRow> {
  if (!Number.isInteger(rateBp) || rateBp <= 0) throw new Error('Rate must be a positive number (MVR per 1 USD × 10,000).');
  if (rateBp < 10000 || rateBp > 1000000) {
    throw new Error('Rate looks wrong — enter MVR per 1 USD (e.g. 15.42). Typical range is 10–100.');
  }
  const row = await db.exchangeRate.create({ data: { date, rateBp, source: 'MANUAL', isDemo } });
  return { id: row.id, date: row.date, rateBp: row.rateBp, source: row.source };
}

export interface FxBankPosition {
  bankAccountId: string;
  name: string;
  fcBalanceCents: number; // USD held (sum of fc on its GL lines)
  bookBalanceCents: number; // MVR book value of the account
  currentRateBp: number | null;
  currentMvrCents: number; // fcBalance at the latest rate
  unrealizedCents: number; // current − book
  lastEvalRef: string | null;
}

export interface FxPosition {
  rateBp: number | null;
  banks: FxBankPosition[];
  /** open USD receivables (USD credit sales not yet settled in USD) */
  receivables: { customerId: string; customerName: string; fcCents: number; bookCents: number }[];
  /** open USD payables (USD credit purchases not yet settled in USD) */
  payables: { supplierId: string; supplierName: string; fcCents: number; bookCents: number }[];
  totals: { fcAssetsCents: number; fcLiabilitiesCents: number; unrealizedCents: number };
}

export async function getFxPosition(): Promise<FxPosition> {
  await ensureSystemAccounts(db);
  const rate = await currentRate(db);
  const banks = await db.bankAccount.findMany({ where: { isActive: true, currency: 'USD' } });
  const entries = await db.journalEntry.findMany({ where: { status: 'POSTED' }, include: { lines: true } });

  const bankOut: FxBankPosition[] = [];
  for (const ba of banks) {
    let fc = 0;
    let book = 0;
    let lastEvalRef: string | null = null;
    for (const e of entries) {
      for (const l of e.lines) {
        if (l.bankAccountId !== ba.id) continue;
        book += n(l.debitCents) - n(l.creditCents);
        if (l.currency === 'USD' && l.fcCents != null) fc += n(l.fcCents) * (l.debitCents > 0 ? 1 : -1);
      }
    }
    if (ba.fxEvalEntryId) {
      const je = await db.journalEntry.findUnique({ where: { id: ba.fxEvalEntryId } });
      lastEvalRef = je?.ref ?? null;
    }
    const currentMvr = rate ? fxToBaseNum(fc, rate) : book;
    bankOut.push({
      bankAccountId: ba.id,
      name: ba.name,
      fcBalanceCents: fc,
      bookBalanceCents: book,
      currentRateBp: rate,
      currentMvrCents: currentMvr,
      unrealizedCents: currentMvr - book,
      lastEvalRef,
    });
  }

  // open USD AR / AP from subledger rows
  const sales = await db.sale.findMany({ where: { status: 'POSTED', currency: 'USD' } });
  const customers = await db.customer.findMany();
  const custById = new Map(customers.map((c) => [c.id, c.name]));
  const receivables = sales
    .map((s) => {
      const fcOpen = n(s.fcOnCreditCents) - n(s.fcAllocatedCents);
      return { customerId: s.customerId, customerName: custById.get(s.customerId) ?? '?', fcCents: fcOpen, bookCents: n(s.onCreditCents) - n(s.allocatedCents) };
    })
    .filter((r) => r.fcCents > 0);

  const creditTx = await db.transaction.findMany({ where: { status: 'POSTED', method: 'Credit', supplierId: { not: null } } });
  const allocs = await db.allocation.findMany({ where: { kind: 'AP' } });
  const suppliers = await db.supplier.findMany();
  const supById = new Map(suppliers.map((s) => [s.id, s.name]));
  const payables: FxPosition['payables'] = [];
  for (const t of creditTx) {
    if (t.currency !== 'USD' || t.fcAmountCents == null) continue;
    const tAllocs = allocs.filter((a) => a.txId === t.id);
    const fcAlloc = tAllocs.reduce((s, a) => s + n(a.fcCents), 0);
    const bookAlloc = tAllocs.reduce((s, a) => s + n(a.amountCents), 0);
    const fcOpen = n(t.fcAmountCents) - fcAlloc;
    if (fcOpen > 0) {
      payables.push({ supplierId: t.supplierId!, supplierName: supById.get(t.supplierId ?? '') ?? '?', fcCents: fcOpen, bookCents: n(t.amountCents) - bookAlloc });
    }
  }

  const unrealized = bankOut.reduce((s, b) => s + b.unrealizedCents, 0);
  return {
    rateBp: rate,
    banks: bankOut,
    receivables,
    payables,
    totals: {
      fcAssetsCents: bankOut.reduce((s, b) => s + Math.max(b.fcBalanceCents, 0), 0),
      fcLiabilitiesCents: payables.reduce((s, p) => s + p.fcCents, 0),
      unrealizedCents: unrealized,
    },
  };
}

/** Post (or refresh) the unrealized-FX revaluation of one USD bank account. */
export async function revalueBankAccount(bankAccountId: string, actor: string) {
  await ensureSystemAccounts(db);
  const ba0 = await db.bankAccount.findUnique({ where: { id: bankAccountId } });
  if (!ba0) throw new Error('Bank account not found.');
  if (ba0.currency !== 'USD') throw new Error('Only USD accounts are revalued.');
  const rate0 = await currentRate(db);
  if (!rate0) throw new Error('No USD exchange rate recorded yet. Add one in Settings → Exchange rates.');
  return db.$transaction(async (tx) => revalueBankAccountTx(tx, bankAccountId, actor), { timeout: 30000 });
}

/** tx-aware core — also used by the accounting self-test inside its rollback. */
export async function revalueBankAccountTx(tx: Parameters<typeof reverseJournal>[0], bankAccountId: string, actor: string) {
  const ba = await tx.bankAccount.findUnique({ where: { id: bankAccountId } });
  if (!ba) throw new Error('Bank account not found.');
  if (ba.currency !== 'USD') throw new Error('Only USD accounts are revalued.');
  const rate = await currentRate(tx);
  if (!rate) throw new Error('No USD exchange rate recorded yet. Add one in Settings → Exchange rates.');

  // 1) reverse the previous revaluation (if any) so we always measure
  //    from the raw historical book value
  if (ba.fxEvalEntryId) {
    try {
      await reverseJournal(tx, ba.fxEvalEntryId, { date: new Date(), memo: 'FX revaluation refresh — superseded', isDemo: false });
    } catch {
      // already reversed or missing — treat as no previous revaluation
    }
  }

  // 2) recompute the raw position (after the reversal above)
  const entries = await tx.journalEntry.findMany({ where: { status: 'POSTED' }, include: { lines: { where: { bankAccountId } } } });
  let fc = 0;
  let book = 0;
  for (const e of entries) {
    for (const l of e.lines) {
      book += n(l.debitCents) - n(l.creditCents);
      if (l.currency === 'USD' && l.fcCents != null) fc += n(l.fcCents) * (n(l.debitCents) > 0 ? 1 : -1);
    }
  }
  const currentMvr = fxToBaseNum(fc, rate);
  const delta = currentMvr - book;
  if (delta === 0) {
    return { journalRef: null, deltaCents: 0, fcBalanceCents: fc, rateBp: rate, note: 'Book value already matches the current rate — nothing to post.' };
  }

  const glAccount = await tx.account.findUnique({ where: { id: ba.accountId ?? '' } });
  if (!glAccount) throw new Error('The bank account has no GL account. Re-run setup.');
  const fxAcc = await tx.account.findUnique({ where: { code: '4211' } });
  if (!fxAcc) throw new Error('Unrealized FX account (4211) is missing. Re-run setup.');

  const lines =
    delta > 0
      ? [
          { accountId: glAccount.id, debit: delta, bankAccountId: ba.id, memo: `FX revaluation @ ${(rate / 10000).toFixed(4)}` },
          { accountId: fxAcc.id, credit: delta, memo: `Unrealized FX gain — ${ba.name}` },
        ]
      : [
          { accountId: fxAcc.id, debit: -delta, memo: `Unrealized FX loss — ${ba.name}` },
          { accountId: glAccount.id, credit: -delta, bankAccountId: ba.id, memo: `FX revaluation @ ${(rate / 10000).toFixed(4)}` },
        ];
  const je = await createPostedJournal(tx, {
    date: new Date(),
    memo: `Unrealized FX revaluation — ${ba.name} (USD ${(fc / 100).toFixed(2)} @ ${(rate / 10000).toFixed(4)})`,
    sourceModule: 'ADJUSTMENT',
    sourceType: 'FX_REVALUATION',
    sourceId: ba.id,
    lines,
  });
  await tx.bankAccount.update({ where: { id: ba.id }, data: { fxEvalEntryId: je.id } });
  await tx.auditLog.create({
    data: { actor, action: 'POST', entity: 'JournalEntry', entityId: je.id, summary: `FX revaluation ${je.ref} — ${ba.name}: ${delta > 0 ? 'gain' : 'loss'} MVR ${(Math.abs(delta) / 100).toFixed(2)}` },
  });
  return { journalRef: je.ref, deltaCents: delta, fcBalanceCents: fc, rateBp: rate };
}
