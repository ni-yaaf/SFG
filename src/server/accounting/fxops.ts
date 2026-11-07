import { db } from '@/lib/db';
import { n } from '@/lib/bigmoney';
import type { Prisma } from '@prisma/client';
import { currentRate, fxToBaseNum, FxError } from '@/server/accounting/fx';
import { ensureSystemAccounts } from '@/server/accounting/coa';
import { createPostedJournal, reverseJournal, type LineSpec } from '@/server/accounting/engine';

// SFG — FX operations: exchange-rate management, unrealized-FX revaluation of
// USD bank accounts AND open USD receivables/payables, and the FX position
// report.
//
// Revaluation model (classic reverse-previous), applied to each domain
// independently: posting/refreshing a revaluation first reverses the domain's
// previous revaluation entry (if any) — returning the books to raw historical
// rates — then books the full current difference between each open item's
// book value and its value at the latest rate. Revaluation lines carry NO
// fcCents (they are pure MVR adjustments), so the underlying holdings are
// never distorted by their own revaluation.
//
// Settlement interplay: when a USD receivable is settled (customer payment)
// or a USD payable paid (supplier payment), the domain's pending revaluation
// is reversed FIRST, inside the same posting. This restores the raw
// booking-rate basis, so the realized FX posted at settlement is the complete
// gain/loss — the earlier unrealized recognition is withdrawn in the same
// event and can never double count. Remaining open items return to raw book
// until the next revaluation run (the live FX position report still shows
// their unrealized exposure at all times).

type TxClient = Prisma.TransactionClient;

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

// ---------- shared bank-position helpers ----------

/** Raw USD position of one bank account from its posted journal lines:
 *  fcCents = USD held (signed by debit), bookCents = MVR book value. */
export async function usdAccountPosition(tx: TxClient | typeof db, bankAccountId: string): Promise<{ fcCents: number; bookCents: number }> {
  const entries = await tx.journalEntry.findMany({ where: { status: 'POSTED' }, include: { lines: { where: { bankAccountId } } } });
  let fc = 0;
  let book = 0;
  for (const e of entries) {
    for (const l of e.lines) {
      book += n(l.debitCents) - n(l.creditCents);
      if (l.currency === 'USD' && l.fcCents != null) fc += n(l.fcCents) * (n(l.debitCents) > 0 ? 1 : -1);
    }
  }
  return { fcCents: fc, bookCents: book };
}

/** Reverse (and clear the pointer to) a bank account's pending unrealized-FX
 *  revaluation, if any. Used by revaluation refresh AND by currency exchanges
 *  out of the account, so both always measure from raw history. */
export async function reversePendingBankRevaluation(tx: TxClient, bankAccountId: string, date: Date): Promise<boolean> {
  const ba = await tx.bankAccount.findUnique({ where: { id: bankAccountId } });
  if (!ba?.fxEvalEntryId) return false;
  const je = await tx.journalEntry.findUnique({ where: { id: ba.fxEvalEntryId } });
  await tx.bankAccount.update({ where: { id: bankAccountId }, data: { fxEvalEntryId: null } }).catch(() => undefined);
  if (!je || je.status !== 'POSTED' || je.reversedById) return false;
  try {
    await reverseJournal(tx, je.id, { date, memo: 'FX revaluation superseded', isDemo: je.isDemo });
    return true;
  } catch {
    return false;
  }
}

// ---------- FX position report ----------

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
  /** open USD receivables: USD credit sales not yet settled in USD + USD agent shipment outstanding */
  receivables: { customerId: string; customerName: string; fcCents: number; bookCents: number }[];
  /** open USD payables (USD credit purchases not yet settled in USD) */
  payables: { supplierId: string; supplierName: string; fcCents: number; bookCents: number }[];
  totals: {
    fcAssetsCents: number;
    fcLiabilitiesCents: number;
    unrealizedCents: number;
    /** unrealized on open USD receivables at the latest rate (positive = gain) */
    arUnrealizedCents: number;
    /** unrealized on open USD payables at the latest rate (positive = gain, i.e. liability decreases) */
    apUnrealizedCents: number;
    lastArEvalRef: string | null;
    lastApEvalRef: string | null;
  };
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

  // ---- open USD AR: credit sales + settled USD shipment outstanding, per customer ----
  const sales = await db.sale.findMany({ where: { status: 'POSTED', currency: 'USD' } });
  const ships = await db.shipment.findMany({ where: { status: 'SETTLED', currency: 'USD' } });
  const customers = await db.customer.findMany();
  const custById = new Map(customers.map((c) => [c.id, c.name]));
  const arMap = new Map<string, { fcCents: number; bookCents: number }>();
  const addAr = (customerId: string, fcCents: number, bookCents: number) => {
    const cur = arMap.get(customerId) ?? { fcCents: 0, bookCents: 0 };
    cur.fcCents += fcCents;
    cur.bookCents += bookCents;
    arMap.set(customerId, cur);
  };
  for (const s of sales) {
    const fcOpen = n(s.fcOnCreditCents) - n(s.fcAllocatedCents);
    if (fcOpen <= 0) continue;
    addAr(s.customerId, fcOpen, n(s.onCreditCents) - n(s.allocatedCents));
  }
  for (const sh of ships) {
    const fcOpen = n(sh.fcNetCents) - n(sh.fcReceivedCents);
    if (fcOpen <= 0) continue;
    addAr(sh.agentId, fcOpen, n(sh.outstandingCents));
  }
  const receivables = [...arMap.entries()]
    .map(([customerId, v]) => ({ customerId, customerName: custById.get(customerId) ?? '?', ...v }))
    .filter((r) => r.fcCents > 0)
    .sort((a, b) => b.fcCents - a.fcCents);

  // ---- open USD AP from subledger rows ----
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
  // live unrealized on open AR/AP at the latest rate
  const arUnrealized = rate ? receivables.reduce((s, r) => s + (fxToBaseNum(r.fcCents, rate) - r.bookCents), 0) : 0;
  const apUnrealized = rate ? payables.reduce((s, p) => s + (p.bookCents - fxToBaseNum(p.fcCents, rate)), 0) : 0;
  const lastAr = await db.journalEntry.findFirst({ where: { sourceType: 'FX_REVALUATION_AR', status: 'POSTED', reversedById: null } });
  const lastAp = await db.journalEntry.findFirst({ where: { sourceType: 'FX_REVALUATION_AP', status: 'POSTED', reversedById: null } });

  return {
    rateBp: rate,
    banks: bankOut,
    receivables,
    payables,
    totals: {
      fcAssetsCents: bankOut.reduce((s, b) => s + Math.max(b.fcBalanceCents, 0), 0),
      fcLiabilitiesCents: payables.reduce((s, p) => s + p.fcCents, 0),
      unrealizedCents: unrealized,
      arUnrealizedCents: arUnrealized,
      apUnrealizedCents: apUnrealized,
      lastArEvalRef: lastAr?.ref ?? null,
      lastApEvalRef: lastAp?.ref ?? null,
    },
  };
}

// ---------- USD bank revaluation (4211, reverse-previous) ----------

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
export async function revalueBankAccountTx(tx: TxClient, bankAccountId: string, actor: string) {
  const ba = await tx.bankAccount.findUnique({ where: { id: bankAccountId } });
  if (!ba) throw new Error('Bank account not found.');
  if (ba.currency !== 'USD') throw new Error('Only USD accounts are revalued.');
  const rate = await currentRate(tx);
  if (!rate) throw new Error('No USD exchange rate recorded yet. Add one in Settings → Exchange rates.');

  // 1) reverse the previous revaluation (if any) so we always measure
  //    from the raw historical book value
  await reversePendingBankRevaluation(tx, bankAccountId, new Date());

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

// ---------- AR / AP revaluation (4211, reverse-previous, per-party lines) ----------

const AR_REVAL_SOURCE = 'FX_REVALUATION_AR';
const AP_REVAL_SOURCE = 'FX_REVALUATION_AP';

async function pendingRevalEntry(tx: TxClient, sourceType: string) {
  return tx.journalEntry.findFirst({ where: { sourceType, status: 'POSTED', reversedById: null } });
}

/** Reverse the pending AR or AP revaluation (used when a settlement restores
 *  the raw booking-rate basis, and by each revaluation refresh). */
export async function reversePendingArApRevaluation(tx: TxClient, date: Date, kind: 'AR' | 'AP'): Promise<boolean> {
  const je = await pendingRevalEntry(tx, kind === 'AR' ? AR_REVAL_SOURCE : AP_REVAL_SOURCE);
  if (!je) return false;
  try {
    await reverseJournal(tx, je.id, {
      date,
      memo: `Unrealized FX revaluation (${kind}) reversed — settlement restores the booking-rate basis`,
      isDemo: je.isDemo,
    });
    return true;
  } catch {
    return false;
  }
}

export interface ArApRevalDomainResult {
  journalRef: string | null;
  deltaCents: number; // gain-signed net for the domain
  parties: number;
  note?: string;
}

export interface ArApRevalResult {
  rateBp: number;
  ar: ArApRevalDomainResult;
  ap: ArApRevalDomainResult;
}

/** Post (or refresh) the unrealized-FX revaluation of open USD receivables and
 *  payables at the latest rate. Per-party journal lines keep the AR/AP
 *  subledgers consistent with the control accounts. tx-aware for the self-test. */
export async function revalueArApTx(tx: TxClient, actor: string): Promise<ArApRevalResult> {
  await ensureSystemAccounts(tx);
  const rate = await currentRate(tx);
  if (!rate) throw new FxError('No USD exchange rate recorded yet. Add one in Settings → Exchange rates.');
  const fxAcc = await tx.account.findUnique({ where: { code: '4211' } });
  if (!fxAcc) throw new FxError('Unrealized FX account (4211) is missing. Re-run setup.');
  const ar = await oneAccount(tx, 'AR', 'Accounts receivable');
  const ap = await oneAccount(tx, 'AP', 'Accounts payable');

  // reverse previous revaluations first (reverse-previous, never stacks)
  await reversePendingArApRevaluation(tx, new Date(), 'AR');
  await reversePendingArApRevaluation(tx, new Date(), 'AP');

  // ---- open USD AR per customer (credit sales + agent shipment outstanding) ----
  const sales = await tx.sale.findMany({ where: { status: 'POSTED', currency: 'USD' } });
  const ships = await tx.shipment.findMany({ where: { status: 'SETTLED', currency: 'USD' } });
  const customers = await tx.customer.findMany();
  const custById = new Map(customers.map((c) => [c.id, c]));
  const arMap = new Map<string, { fcCents: number; bookCents: number }>();
  const addAr = (customerId: string, fcCents: number, bookCents: number) => {
    const cur = arMap.get(customerId) ?? { fcCents: 0, bookCents: 0 };
    cur.fcCents += fcCents;
    cur.bookCents += bookCents;
    arMap.set(customerId, cur);
  };
  for (const s of sales) {
    const fcOpen = n(s.fcOnCreditCents) - n(s.fcAllocatedCents);
    if (fcOpen <= 0) continue;
    addAr(s.customerId, fcOpen, n(s.onCreditCents) - n(s.allocatedCents));
  }
  for (const sh of ships) {
    const fcOpen = n(sh.fcNetCents) - n(sh.fcReceivedCents);
    if (fcOpen <= 0) continue;
    addAr(sh.agentId, fcOpen, n(sh.outstandingCents));
  }

  // ---- open USD AP per supplier ----
  const creditTx = await tx.transaction.findMany({ where: { status: 'POSTED', method: 'Credit', supplierId: { not: null } } });
  const allocs = await tx.allocation.findMany({ where: { kind: 'AP' } });
  const suppliers = await tx.supplier.findMany();
  const supById = new Map(suppliers.map((s) => [s.id, s]));
  const apMap = new Map<string, { fcCents: number; bookCents: number }>();
  for (const t of creditTx) {
    if (t.currency !== 'USD' || t.fcAmountCents == null) continue;
    const tAllocs = allocs.filter((a) => a.txId === t.id);
    const fcOpen = n(t.fcAmountCents) - tAllocs.reduce((s, a) => s + n(a.fcCents), 0);
    if (fcOpen <= 0) continue;
    const cur = apMap.get(t.supplierId!) ?? { fcCents: 0, bookCents: 0 };
    cur.fcCents += fcOpen;
    cur.bookCents += n(t.amountCents) - tAllocs.reduce((s, a) => s + n(a.amountCents), 0);
    apMap.set(t.supplierId!, cur);
  }

  // ---- AR revaluation entry (per-party lines; gain = debit AR / credit 4211) ----
  let arResult: ArApRevalDomainResult = { journalRef: null, deltaCents: 0, parties: 0, note: 'No open USD receivables — nothing to revalue.' };
  {
    const parties: { id: string; name: string; delta: number }[] = [];
    for (const [customerId, v] of arMap) {
      if (v.fcCents <= 0) continue;
      const delta = fxToBaseNum(v.fcCents, rate) - v.bookCents;
      if (delta === 0) continue;
      parties.push({ id: customerId, name: custById.get(customerId)?.name ?? '?', delta });
    }
    if (parties.length > 0) {
      const lines: LineSpec[] = [];
      for (const party of parties) {
        if (party.delta > 0) {
          lines.push({ accountId: ar.id, debit: party.delta, partyType: 'CUSTOMER', partyId: party.id, memo: `Unrealized FX gain — ${party.name}` });
          lines.push({ accountId: fxAcc.id, credit: party.delta, memo: `Unrealized FX gain — AR ${party.name}` });
        } else {
          lines.push({ accountId: fxAcc.id, debit: -party.delta, memo: `Unrealized FX loss — AR ${party.name}` });
          lines.push({ accountId: ar.id, credit: -party.delta, partyType: 'CUSTOMER', partyId: party.id, memo: `Unrealized FX loss — ${party.name}` });
        }
      }
      const je = await createPostedJournal(tx, {
        date: new Date(),
        memo: `Unrealized FX revaluation — open USD receivables @ ${(rate / 10000).toFixed(4)}`,
        sourceModule: 'ADJUSTMENT',
        sourceType: AR_REVAL_SOURCE,
        lines,
      });
      const net = parties.reduce((s, p) => s + p.delta, 0);
      await tx.auditLog.create({
        data: { actor, action: 'POST', entity: 'JournalEntry', entityId: je.id, summary: `AR FX revaluation ${je.ref}: net ${net >= 0 ? 'gain' : 'loss'} MVR ${(Math.abs(net) / 100).toFixed(2)} across ${parties.length} customer(s)` },
      });
      arResult = { journalRef: je.ref, deltaCents: net, parties: parties.length };
    } else if (arMap.size > 0) {
      arResult = { journalRef: null, deltaCents: 0, parties: 0, note: 'Open USD receivables already match the current rate — nothing to post.' };
    }
  }

  // ---- AP revaluation entry (gain = liability decreases: debit AP / credit 4211) ----
  let apResult: ArApRevalDomainResult = { journalRef: null, deltaCents: 0, parties: 0, note: 'No open USD payables — nothing to revalue.' };
  {
    const parties: { id: string; name: string; delta: number }[] = [];
    for (const [supplierId, v] of apMap) {
      if (v.fcCents <= 0) continue;
      const delta = v.bookCents - fxToBaseNum(v.fcCents, rate); // positive = payable shrinks = gain
      if (delta === 0) continue;
      parties.push({ id: supplierId, name: supById.get(supplierId)?.name ?? '?', delta });
    }
    if (parties.length > 0) {
      const lines: LineSpec[] = [];
      for (const party of parties) {
        if (party.delta > 0) {
          lines.push({ accountId: ap.id, debit: party.delta, partyType: 'SUPPLIER', partyId: party.id, memo: `Unrealized FX gain — ${party.name}` });
          lines.push({ accountId: fxAcc.id, credit: party.delta, memo: `Unrealized FX gain — AP ${party.name}` });
        } else {
          lines.push({ accountId: fxAcc.id, debit: -party.delta, memo: `Unrealized FX loss — AP ${party.name}` });
          lines.push({ accountId: ap.id, credit: -party.delta, partyType: 'SUPPLIER', partyId: party.id, memo: `Unrealized FX loss — ${party.name}` });
        }
      }
      const je = await createPostedJournal(tx, {
        date: new Date(),
        memo: `Unrealized FX revaluation — open USD payables @ ${(rate / 10000).toFixed(4)}`,
        sourceModule: 'ADJUSTMENT',
        sourceType: AP_REVAL_SOURCE,
        lines,
      });
      const net = parties.reduce((s, p) => s + p.delta, 0);
      await tx.auditLog.create({
        data: { actor, action: 'POST', entity: 'JournalEntry', entityId: je.id, summary: `AP FX revaluation ${je.ref}: net ${net >= 0 ? 'gain' : 'loss'} MVR ${(Math.abs(net) / 100).toFixed(2)} across ${parties.length} supplier(s)` },
      });
      apResult = { journalRef: je.ref, deltaCents: net, parties: parties.length };
    } else if (apMap.size > 0) {
      apResult = { journalRef: null, deltaCents: 0, parties: 0, note: 'Open USD payables already match the current rate — nothing to post.' };
    }
  }

  return { rateBp: rate, ar: arResult, ap: apResult };
}

async function oneAccount(tx: TxClient, category: string, label: string) {
  // AR/AP control accounts are single system accounts; find by category.
  const rows = await tx.account.findMany({ where: { category, isActive: true } });
  if (!rows.length) throw new FxError(`${label} account is missing. Re-run setup.`);
  return rows[0];
}

/** db wrapper for the API route. */
export async function revalueArAp(actor: string): Promise<ArApRevalResult> {
  return db.$transaction(async (tx) => revalueArApTx(tx, actor), { timeout: 30000 });
}
