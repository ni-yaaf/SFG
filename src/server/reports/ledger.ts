import { db } from '@/lib/db';
import type { Prisma } from '@prisma/client';
import { n } from '@/lib/bigmoney';

// SFG — ledger-derived reporting. Everything is computed from POSTED journal
// lines. All functions accept an optional client so the self-test suite can
// run them inside a rolled-back transaction.
// Journal lines are read through toNumLines() so every downstream computation
// works in plain JS numbers (money columns are 64-bit BigInt in the database).

type Client = Prisma.TransactionClient | typeof db;

export interface LedgerFilter {
  from?: Date;
  to?: Date;
}

interface NumLine {
  id: string;
  entryId: string;
  accountId: string;
  debitCents: number;
  creditCents: number;
  currency: string;
  fcCents: number | null;
  fxRateBp: number | null;
  partyType: string | null;
  partyId: string | null;
  bankAccountId: string | null;
  loanId: string | null;
  shipmentId: string | null;
  tripId: string | null;
  saleId: string | null;
  invoiceId: string | null;
  assetId: string | null;
  speciesId: string | null;
  recurringId: string | null;
  memo: string;
}

interface NumEntry {
  id: string;
  ref: string;
  date: Date;
  memo: string;
  status: string;
  divisionId: string | null;
  divisionScope: string;
  sourceModule: string;
  sourceType: string;
  sourceId: string | null;
  isDemo: boolean;
  lines: NumLine[];
}

type RawLine = Prisma.JournalLineGetPayload<Record<string, never>>;

function toNumLine(l: RawLine): NumLine {
  return {
    ...l,
    debitCents: n(l.debitCents),
    creditCents: n(l.creditCents),
    fcCents: l.fcCents == null ? null : n(l.fcCents),
  };
}

function toNumEntry<T extends { lines: RawLine[] }>(e: T): Omit<T, 'lines'> & { lines: NumLine[] } {
  return { ...e, lines: e.lines.map(toNumLine) };
}

async function postedEntries(client: Client, f: LedgerFilter): Promise<NumEntry[]> {
  const entries = await client.journalEntry.findMany({
    where: {
      status: 'POSTED',
      date: { gte: f.from, lte: f.to },
    },
    include: { lines: true },
    orderBy: { date: 'asc' } as never,
  });
  return entries.map(toNumEntry);
}

export interface TrialBalanceRow {
  code: string;
  name: string;
  type: string;
  debit: number;
  credit: number;
  balance: number;
}

export async function getTrialBalance(f: LedgerFilter = {}, client: Client = db) {
  const entries = await postedEntries(client, f);
  const accounts = await client.account.findMany();
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const totals = new Map<string, { debit: number; credit: number }>();
  for (const e of entries) {
    for (const l of e.lines) {
      const cur = totals.get(l.accountId) ?? { debit: 0, credit: 0 };
      cur.debit += l.debitCents;
      cur.credit += l.creditCents;
      totals.set(l.accountId, cur);
    }
  }
  const rows: TrialBalanceRow[] = [];
  let totalDebit = 0;
  let totalCredit = 0;
  for (const a of accounts) {
    const t = totals.get(a.id);
    if (!t || (t.debit === 0 && t.credit === 0)) continue;
    const net = t.debit - t.credit;
    const isDebitNormal = a.type === 'ASSET' || a.type === 'EXPENSE';
    rows.push({ code: a.code, name: a.name, type: a.type, debit: t.debit, credit: t.credit, balance: isDebitNormal ? net : -net });
    totalDebit += t.debit;
    totalCredit += t.credit;
  }
  rows.sort((a, b) => a.code.localeCompare(b.code));
  return { rows, totalDebit, totalCredit, balanced: totalDebit === totalCredit, entries: entries.length };
}

export async function getAccountBalances(f: { to?: Date } = {}, client: Client = db) {
  const entries = await postedEntries(client, { to: f.to });
  const accounts = await client.account.findMany();
  const byId = new Map(accounts.map((a) => [a.id, a]));
  void byId;
  const totals = new Map<string, { debit: number; credit: number }>();
  for (const e of entries) {
    for (const l of e.lines) {
      const cur = totals.get(l.accountId) ?? { debit: 0, credit: 0 };
      cur.debit += l.debitCents;
      cur.credit += l.creditCents;
      totals.set(l.accountId, cur);
    }
  }
  const out: Record<string, { id: string; code: string; name: string; type: string; category: string; debit: number; credit: number; balance: number }> = {};
  for (const a of accounts) {
    const t = totals.get(a.id) ?? { debit: 0, credit: 0 };
    const net = t.debit - t.credit;
    const isDebitNormal = a.type === 'ASSET' || a.type === 'EXPENSE';
    out[a.code] = {
      id: a.id,
      code: a.code,
      name: a.name,
      type: a.type,
      category: a.category,
      debit: t.debit,
      credit: t.credit,
      balance: isDebitNormal ? net : -net,
    };
  }
  return out;
}

export async function getGeneralLedger(accountId: string, f: LedgerFilter = {}, client: Client = db) {
  const account = await client.account.findUnique({ where: { id: accountId } });
  if (!account) throw new Error('Account not found');
  const isDebitNormal = account.type === 'ASSET' || account.type === 'EXPENSE';
  // Opening balance: every posted line of this account BEFORE the reporting
  // period, so a mid-history report still shows correct running balances.
  let opening = 0;
  if (f.from) {
    const prior = await client.journalEntry.findMany({
      where: { status: 'POSTED', date: { lt: f.from } },
      include: { lines: { where: { accountId } } },
    });
    for (const e of prior) {
      for (const l of e.lines) {
        opening += isDebitNormal ? n(l.debitCents) - n(l.creditCents) : n(l.creditCents) - n(l.debitCents);
      }
    }
  }
  const entries = await postedEntries(client, f);
  let running = opening;
  const rows: { date: Date; ref: string; memo: string; debit: number; credit: number; balance: number; entryId: string }[] = [];
  for (const e of entries) {
    for (const l of e.lines) {
      if (l.accountId !== accountId) continue;
      running += isDebitNormal ? l.debitCents - l.creditCents : l.creditCents - l.debitCents;
      rows.push({
        date: e.date,
        ref: e.ref,
        memo: l.memo || e.memo,
        debit: l.debitCents,
        credit: l.creditCents,
        balance: running,
        entryId: e.id,
      });
    }
  }
  return { account, opening, rows, closing: running };
}

// ---------- AR / AP subledgers ----------
export interface PartyBalance {
  id: string;
  name: string;
  type: string;
  balanceCents: number;
}

export async function getARByCustomer(client: Client = db): Promise<PartyBalance[]> {
  const arAccounts = await client.account.findMany({ where: { category: 'AR' } });
  const arIds = new Set(arAccounts.map((a) => a.id));
  const entries = await postedEntries(client, {});
  const customers = await client.customer.findMany();
  const byId = new Map(customers.map((c) => [c.id, c]));
  const totals = new Map<string, number>();
  for (const e of entries) {
    for (const l of e.lines) {
      if (!arIds.has(l.accountId) || !l.partyId) continue;
      totals.set(l.partyId, (totals.get(l.partyId) ?? 0) + (l.debitCents - l.creditCents));
    }
  }
  const out: PartyBalance[] = [];
  for (const [id, bal] of totals) {
    const c = byId.get(id);
    if (c) out.push({ id, name: c.name, type: c.type, balanceCents: bal });
  }
  return out.sort((a, b) => b.balanceCents - a.balanceCents);
}

export async function getAPBySupplier(client: Client = db): Promise<PartyBalance[]> {
  const apAccounts = await client.account.findMany({ where: { category: 'AP' } });
  const apIds = new Set(apAccounts.map((a) => a.id));
  const entries = await postedEntries(client, {});
  const suppliers = await client.supplier.findMany();
  const byId = new Map(suppliers.map((s) => [s.id, s]));
  const totals = new Map<string, number>();
  for (const e of entries) {
    for (const l of e.lines) {
      if (!apIds.has(l.accountId) || !l.partyId) continue;
      totals.set(l.partyId, (totals.get(l.partyId) ?? 0) + (l.creditCents - l.debitCents));
    }
  }
  const out: PartyBalance[] = [];
  for (const [id, bal] of totals) {
    const s = byId.get(id);
    if (s) out.push({ id, name: s.name, type: 'SUPPLIER', balanceCents: bal });
  }
  return out.sort((a, b) => b.balanceCents - a.balanceCents);
}

// ---------- bank book ----------
export async function getBankBook(bankAccountId: string, client: Client = db) {
  const entries = await postedEntries(client, {});
  let running = 0;
  const rows: { date: Date; ref: string; memo: string; inflow: number; outflow: number; balance: number; entryId: string; lineId: string }[] = [];
  for (const e of entries) {
    for (const l of e.lines) {
      if (l.bankAccountId !== bankAccountId) continue;
      running += l.debitCents - l.creditCents;
      rows.push({
        date: e.date,
        ref: e.ref,
        memo: l.memo || e.memo,
        inflow: l.debitCents,
        outflow: l.creditCents,
        balance: running,
        entryId: e.id,
        lineId: l.id,
      });
    }
  }
  return { rows, closing: running };
}

// ---------- inventory valuation ----------
export interface SpeciesValuation {
  speciesId: string;
  name: string;
  weightG: number;
  valueCents: number;
  avgCentsPerKg: number;
}

export async function getInventoryValuation(client: Client = db): Promise<SpeciesValuation[]> {
  const moves = await client.inventoryMove.findMany({ orderBy: { date: 'asc' } });
  const species = await client.fishSpecies.findMany();
  const byId = new Map(species.map((s) => [s.id, s]));
  const state = new Map<string, { w: number; v: number }>();
  for (const m of moves) {
    const cur = state.get(m.speciesId) ?? { w: 0, v: 0 };
    if (m.direction === 'IN') {
      cur.w += m.weightG;
      cur.v += n(m.totalCostCents);
    } else {
      cur.w -= m.weightG;
      cur.v -= n(m.totalCostCents);
    }
    state.set(m.speciesId, cur);
  }
  const out: SpeciesValuation[] = [];
  for (const [speciesId, s] of state) {
    const sp = byId.get(speciesId);
    if (!sp) continue;
    if (s.w <= 0 && s.v <= 0) continue;
    out.push({
      speciesId,
      name: sp.name,
      weightG: s.w,
      valueCents: s.v,
      avgCentsPerKg: s.w > 0 ? Math.round(s.v / (s.w / 1000)) : 0,
    });
  }
  return out.sort((a, b) => b.valueCents - a.valueCents);
}

export async function getConsignmentValue(client: Client = db): Promise<number> {
  const acc = await client.account.findFirst({ where: { category: 'CONSIGNMENT' } });
  if (!acc) return 0;
  const entries = await postedEntries(client, {});
  let v = 0;
  for (const e of entries) for (const l of e.lines) if (l.accountId === acc.id) v += l.debitCents - l.creditCents;
  return v;
}

// ---------- loans subledger ----------
export async function getLoanBalances(client: Client = db) {
  const loans = await client.loan.findMany({ where: { status: { not: 'REVERSED' } }, orderBy: { startDate: 'asc' } });
  const payments = await client.loanPayment.findMany();
  const installments = await client.loanInstallment.findMany({ orderBy: { seq: 'asc' } });
  const byLoan = new Map<string, { paidPrincipal: number; paidInterest: number }>();
  for (const p of payments) {
    const cur = byLoan.get(p.loanId) ?? { paidPrincipal: 0, paidInterest: 0 };
    cur.paidPrincipal += n(p.principalCents);
    cur.paidInterest += n(p.interestCents);
    byLoan.set(p.loanId, cur);
  }
  return loans.map((l) => {
    const paid = byLoan.get(l.id) ?? { paidPrincipal: 0, paidInterest: 0 };
    const inst = installments.filter((i) => i.loanId === l.id);
    const principal = n(l.principalCents);
    return {
      ...l,
      principalCents: principal,
      paidPrincipalCents: paid.paidPrincipal,
      paidInterestCents: paid.paidInterest,
      remainingPrincipalCents: principal - paid.paidPrincipal,
      remainingInterestCents: Math.max(inst.reduce((s, i) => s + n(i.interestCents), 0) - paid.paidInterest, 0),
      installments: inst.map((i) => ({
        ...i,
        principalCents: n(i.principalCents),
        interestCents: n(i.interestCents),
        paidPrincipalCents: n(i.paidPrincipalCents),
        paidInterestCents: n(i.paidInterestCents),
      })),
    };
  });
}
