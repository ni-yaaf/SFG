import { db } from '@/lib/db';
import type { Prisma } from '@prisma/client';
import { n } from '@/lib/bigmoney';
import { getAccountBalances } from './ledger';

// SFG — financial statements, all derived from posted journal entries.
// All functions accept an optional client (used by the self-test suite).
type Client = Prisma.TransactionClient | typeof db;

export interface Period {
  from: Date;
  to: Date;
}

export interface DivisionInfo {
  id: string;
  name: string;
  allocation: number;
}

async function loadDivisions(client: Client): Promise<DivisionInfo[]> {
  const rows = await client.division.findMany({ where: { status: 'ACTIVE' } });
  return rows.map((d) => ({ id: d.id, name: d.name, allocation: d.allocation }));
}

interface FlatLine {
  accountId: string;
  code: string;
  type: string;
  category: string;
  divisionId: string | null;
  divisionScope: string;
  debit: number;
  credit: number;
}

async function flatLines(p: Period, client: Client = db): Promise<FlatLine[]> {
  const entries = await client.journalEntry.findMany({
    where: { status: 'POSTED', date: { gte: p.from, lte: p.to } },
    include: { lines: true },
  });
  const accounts = await client.account.findMany();
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const out: FlatLine[] = [];
  for (const e of entries) {
    for (const l of e.lines) {
      const a = byId.get(l.accountId);
      if (!a) continue;
      out.push({
        accountId: a.id,
        code: a.code,
        type: a.type,
        category: a.category,
        divisionId: e.divisionId,
        divisionScope: e.divisionScope,
        debit: n(l.debitCents),
        credit: n(l.creditCents),
      });
    }
  }
  return out;
}

export interface StatementLineItem {
  code: string;
  name: string;
  amount: number;
  divisionAmounts?: Record<string, number>;
}

export interface IncomeStatement {
  period: Period;
  revenue: StatementLineItem[];
  totalRevenue: number;
  cogs: StatementLineItem[];
  totalCogs: number;
  grossProfit: number;
  expenses: StatementLineItem[];
  totalExpenses: number;
  netProfit: number;
  margins: { grossPct: number | null; netPct: number | null };
  divisionBreakdown: {
    divisionId: string;
    name: string;
    revenue: number;
    cogs: number;
    expenses: number;
    netProfit: number;
    ownRevenue: number;
    allocatedRevenue: number;
    isHeadOffice?: boolean;
  }[];
}

export async function getIncomeStatement(p: Period, _opts: { compareWith?: Period } = {}, client: Client = db): Promise<IncomeStatement> {
  const lines = await flatLines(p, client);
  const divisions = await loadDivisions(client);
  const accounts = await client.account.findMany();
  const accountByCode = new Map(accounts.map((a) => [a.code, a]));

  const buildItem = (codeList: string[]): { items: StatementLineItem[]; total: number } => {
    const items: StatementLineItem[] = [];
    let total = 0;
    for (const code of codeList) {
      const a = accountByCode.get(code);
      if (!a) continue;
      let amount = 0;
      const divisionAmounts: Record<string, number> = {};
      for (const l of lines) {
        if (l.accountId !== a.id) continue;
        const val = a.type === 'EXPENSE' || a.type === 'ASSET' ? l.debit - l.credit : l.credit - l.debit;
        amount += val;
        if (l.divisionScope === 'DIVISION' && l.divisionId) {
          divisionAmounts[l.divisionId] = (divisionAmounts[l.divisionId] ?? 0) + val;
        } else if (l.divisionScope === 'SHARED') {
          const shareSum = divisions.reduce((s, d) => s + d.allocation, 0);
          for (const d of divisions) {
            const share = shareSum > 0 ? d.allocation / shareSum : 0;
            divisionAmounts[d.id] = (divisionAmounts[d.id] ?? 0) + val * share;
          }
        }
      }
      if (amount === 0 && Object.values(divisionAmounts).every((v) => v === 0)) continue;
      items.push({ code, name: a.name, amount, divisionAmounts });
      total += amount;
    }
    return { items, total };
  };

  const rev = buildItem(['4000', '4010', '4020', '4100', '4200', '4210', '4211']);
  const cogs = buildItem(['4500']);
  const exp = buildItem(['5000', '5010', '5020', '5030', '5040', '5050', '5060', '5070', '5080', '5090', '5100', '5110']);

  const grossProfit = rev.total - cogs.total;
  const netProfit = grossProfit - exp.total;

  const divisionBreakdown: IncomeStatement['divisionBreakdown'] = [];
  let headOfficeRev = 0;
  let headOfficeCogs = 0;
  let headOfficeExp = 0;
  for (const l of lines) {
    if (l.divisionScope !== 'HEAD_OFFICE') continue;
    if (l.type === 'REVENUE') headOfficeRev += l.credit - l.debit;
    if (l.category === 'COGS') headOfficeCogs += l.debit - l.credit;
    if (l.type === 'EXPENSE') headOfficeExp += l.debit - l.credit;
  }
  divisionBreakdown.push({
    divisionId: 'HEAD_OFFICE',
    name: 'Head office / admin',
    revenue: headOfficeRev,
    cogs: headOfficeCogs,
    expenses: headOfficeExp,
    netProfit: headOfficeRev - headOfficeCogs - headOfficeExp,
    ownRevenue: headOfficeRev,
    allocatedRevenue: 0,
    isHeadOffice: true,
  });
  for (const d of divisions) {
    let ownRev = 0;
    let allocRev = 0;
    let revD = 0;
    let cogsD = 0;
    let expD = 0;
    for (const item of rev.items) revD += item.divisionAmounts?.[d.id] ?? 0;
    for (const item of cogs.items) cogsD += item.divisionAmounts?.[d.id] ?? 0;
    for (const item of exp.items) expD += item.divisionAmounts?.[d.id] ?? 0;
    for (const l of lines) {
      if (l.type === 'REVENUE' && l.divisionScope === 'DIVISION' && l.divisionId === d.id) ownRev += l.credit - l.debit;
      if (l.type === 'REVENUE' && l.divisionScope === 'SHARED') {
        const shareSum = divisions.reduce((s, x) => s + x.allocation, 0);
        allocRev += shareSum > 0 ? (l.credit - l.debit) * (d.allocation / shareSum) : 0;
      }
    }
    divisionBreakdown.push({
      divisionId: d.id,
      name: d.name,
      revenue: revD,
      cogs: cogsD,
      expenses: expD,
      netProfit: revD - cogsD - expD,
      ownRevenue: ownRev,
      allocatedRevenue: allocRev,
    });
  }

  return {
    period: p,
    revenue: rev.items,
    totalRevenue: rev.total,
    cogs: cogs.items,
    totalCogs: cogs.total,
    grossProfit,
    expenses: exp.items,
    totalExpenses: exp.total,
    netProfit,
    margins: {
      grossPct: rev.total > 0 ? (grossProfit / rev.total) * 100 : null,
      netPct: rev.total > 0 ? (netProfit / rev.total) * 100 : null,
    },
    divisionBreakdown,
  };
}

// ---------- balance sheet ----------
export interface BalanceSheet {
  asOf: Date;
  assets: { code: string; name: string; amount: number; contra?: boolean }[];
  totalAssets: number;
  liabilities: { code: string; name: string; amount: number }[];
  totalLiabilities: number;
  equity: { code: string; name: string; amount: number }[];
  totalEquity: number;
  currentEarnings: number;
  balanced: boolean;
  check: number;
}

export async function getBalanceSheet(asOf: Date, client: Client = db): Promise<BalanceSheet> {
  const balances = await getAccountBalances({ to: asOf }, client);
  const assets: BalanceSheet['assets'] = [];
  const liabilities: BalanceSheet['liabilities'] = [];
  const equity: BalanceSheet['equity'] = [];
  let totalAssets = 0;
  let totalLiabilities = 0;
  let totalEquityBase = 0;

  for (const b of Object.values(balances)) {
    if (b.balance === 0) continue;
    switch (b.type) {
      case 'ASSET': {
        const contra = b.category === 'ACC_DEP';
        const amount = contra ? -Math.abs(b.balance) : b.balance;
        assets.push({ code: b.code, name: b.name, amount, contra });
        totalAssets += amount;
        break;
      }
      case 'LIABILITY':
        liabilities.push({ code: b.code, name: b.name, amount: b.balance });
        totalLiabilities += b.balance;
        break;
      case 'EQUITY': {
        const contra = b.category === 'DRAWINGS';
        const amount = contra ? -Math.abs(b.balance) : b.balance;
        equity.push({ code: b.code, name: b.name, amount });
        totalEquityBase += amount;
        break;
      }
    }
  }

  const is = await getIncomeStatement({ from: new Date(2000, 0, 1), to: asOf }, {}, client);
  const currentEarnings = is.netProfit;
  const totalEquity = totalEquityBase + currentEarnings;

  assets.sort((a, b) => a.code.localeCompare(b.code));
  liabilities.sort((a, b) => a.code.localeCompare(b.code));
  equity.sort((a, b) => a.code.localeCompare(b.code));
  const check = totalAssets - totalLiabilities - totalEquity;
  return {
    asOf,
    assets,
    totalAssets,
    liabilities,
    totalLiabilities,
    equity,
    totalEquity,
    currentEarnings,
    balanced: Math.abs(check) < 1,
    check,
  };
}

// ---------- cash flow (direct) ----------
export interface CashFlowStatement {
  period: Period;
  operating: { label: string; amount: number }[];
  investing: { label: string; amount: number }[];
  financing: { label: string; amount: number }[];
  netChange: number;
  opening: number;
  closing: number;
  transfers: number;
}

export async function getCashFlow(p: Period, client: Client = db): Promise<CashFlowStatement> {
  const entries = await client.journalEntry.findMany({
    where: { status: 'POSTED', date: { gte: p.from, lte: p.to } },
    include: { lines: true },
  });
  const accounts = await client.account.findMany();
  const byId = new Map(accounts.map((a) => [a.id, a]));

  const before = await client.journalEntry.findMany({
    where: { status: 'POSTED', date: { lt: p.from } },
    include: { lines: true },
  });
  let opening = 0;
  for (const e of before) {
    for (const l of e.lines) {
      if (l.bankAccountId) opening += n(l.debitCents) - n(l.creditCents);
    }
  }

  const operating = new Map<string, number>();
  const investing = new Map<string, number>();
  const financing = new Map<string, number>();
  let netChange = 0;
  let transfers = 0;

  const classify = (category: string): 'operating' | 'investing' | 'financing' => {
    switch (category) {
      case 'FIXED_ASSET':
      case 'ACC_DEP':
        return 'investing';
      case 'CAPITAL':
      case 'CONTRIBUTIONS':
      case 'RETAINED':
      case 'DRAWINGS':
      case 'OPENING_EQUITY':
      case 'LOAN_ST':
      case 'LOAN_LT':
      case 'LOANS_RCV':
        return 'financing';
      default:
        return 'operating';
    }
  };

  for (const e of entries) {
    const cashLines = e.lines.filter((l) => l.bankAccountId);
    if (!cashLines.length) continue;
    const nonCash = e.lines.filter((l) => !l.bankAccountId);
    const onlyOwnAccounts = nonCash.length === 0 && cashLines.length === 2;
    if (onlyOwnAccounts) {
      for (const l of cashLines) netChange += n(l.debitCents) - n(l.creditCents);
      continue;
    }
    for (const cl of cashLines) {
      const cashDelta = n(cl.debitCents) - n(cl.creditCents);
      netChange += cashDelta;
      if (nonCash.length === 0) continue;
      const weights = nonCash.map((nl) => {
        const a = byId.get(nl.accountId);
        const amt = a && (a.type === 'ASSET' || a.type === 'EXPENSE') ? n(nl.debitCents) - n(nl.creditCents) : n(nl.creditCents) - n(nl.debitCents);
        return Math.abs(amt);
      });
      const totalW = weights.reduce((s, w) => s + w, 0) || 1;
      nonCash.forEach((nl, i) => {
        const a = byId.get(nl.accountId);
        if (!a) return;
        const bucket = classify(a.category);
        const share = (Math.abs(cashDelta) * weights[i]) / totalW;
        const signed = cashDelta >= 0 ? share : -share;
        const target = bucket === 'operating' ? operating : bucket === 'investing' ? investing : financing;
        target.set(a.name, (target.get(a.name) ?? 0) + signed);
      });
    }
  }

  const closing = opening + netChange;
  return {
    period: p,
    operating: [...operating.entries()].map(([label, amount]) => ({ label, amount })).sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount)),
    investing: [...investing.entries()].map(([label, amount]) => ({ label, amount })).sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount)),
    financing: [...financing.entries()].map(([label, amount]) => ({ label, amount })).sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount)),
    netChange,
    opening,
    closing,
    transfers,
  };
}

// ---------- owner's equity statement ----------
export async function getEquityStatement(p: Period, client: Client = db) {
  const is = await getIncomeStatement(p, {}, client);
  const before = await getAccountBalances({ to: new Date(p.from.getTime() - 1) }, client);
  const openingCapital = Object.values(before)
    .filter((b) => b.type === 'EQUITY')
    .reduce((s, b) => s + b.balance, 0);
  const openingEarnings = await getIncomeStatement({ from: new Date(2000, 0, 1), to: new Date(p.from.getTime() - 1) }, {}, client);
  const after = await getAccountBalances({ to: p.to }, client);
  const entries = await client.journalEntry.findMany({
    where: { status: 'POSTED', date: { gte: p.from, lte: p.to } },
    include: { lines: true },
  });
  const allAccounts = await client.account.findMany();
  const accById = new Map(allAccounts.map((a) => [a.id, a]));
  let capitalIn = 0;
  let drawings = 0;
  for (const e of entries) {
    for (const l of e.lines) {
      const a = accById.get(l.accountId);
      if (!a || a.type !== 'EQUITY' || a.category === 'RETAINED') continue;
      if (a.category === 'CAPITAL' || a.category === 'CONTRIBUTIONS' || a.category === 'OPENING_EQUITY') capitalIn += n(l.creditCents) - n(l.debitCents);
      if (a.category === 'DRAWINGS') drawings += n(l.debitCents) - n(l.creditCents);
    }
  }
  const closingEquityAccounts = Object.values(after)
    .filter((b) => b.type === 'EQUITY' && b.category !== 'RETAINED')
    .reduce((s, b) => s + (b.category === 'DRAWINGS' ? -b.balance : b.balance), 0);
  return {
    period: p,
    openingEquity: openingCapital + openingEarnings.netProfit,
    capitalContributions: capitalIn,
    drawings,
    netIncome: is.netProfit,
    closingEquity: closingEquityAccounts + is.netProfit,
  };
}
