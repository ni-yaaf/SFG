import { NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { guard, ok } from '@/server/api';
import { getAccountBalances, getARByCustomer, getAPBySupplier, getInventoryValuation, getLoanBalances } from '@/server/reports/ledger';
import { getIncomeStatement } from '@/server/reports/statements';
import { monthsBetween, monthKey, monthRange, resolvePreset } from '@/lib/dates';
import { n } from '@/lib/bigmoney';

// GET /api/dashboard?preset=this-year|from,to — KPIs, charts, control centre.
// Every number is derived from posted journal entries — nothing is cached.

export const GET = guard(async (req: NextRequest) => {
  const url = new URL(req.url);
  const presetId = url.searchParams.get('preset') ?? 'this-year';
  const preset = resolvePreset(presetId) ?? resolvePreset('this-year')!;
  const divisionFilter = url.searchParams.get('divisionId') ?? '';
  const categoryFilter = url.searchParams.get('category') ?? '';

  const period = { from: preset.from, to: preset.to };
  const today = new Date();

  // ---- KPIs (as of now) ----
  const balances = await getAccountBalances({ to: today });
  const is = await getIncomeStatement(period);
  const isAll = await getIncomeStatement({ from: new Date(2000, 0, 1), to: today });
  const ar = await getARByCustomer();
  const ap = await getAPBySupplier();
  const loans = await getLoanBalances();
  const inv = await getInventoryValuation();
  const bankAccounts = await db.bankAccount.findMany({ where: { isActive: true } });

  const cash = Object.values(balances)
    .filter((b) => b.category === 'CASH' || b.category === 'BANK')
    .reduce((s, b) => s + b.balance, 0);
  const bankTotal = bankAccounts.reduce((s, b) => {
    const glBalance = Object.values(balances).find((x) => x.id === b.accountId)?.balance ?? 0;
    return s + glBalance;
  }, 0);
  const arTotal = ar.reduce((s, a) => s + Math.max(a.balanceCents, 0), 0);
  const apTotal = ap.reduce((s, a) => s + Math.max(a.balanceCents, 0), 0);
  const debtPayable = loans.filter((l) => l.direction === 'PAYABLE').reduce((s, l) => s + Math.max(l.remainingPrincipalCents, 0), 0);
  const debtReceivable = loans.filter((l) => l.direction === 'RECEIVABLE').reduce((s, l) => s + Math.max(l.remainingPrincipalCents, 0), 0);
  const inventoryValue = inv.reduce((s, i) => s + i.valueCents, 0);
  const consignment = balances['1250']?.balance ?? 0;

  const kpis = {
    revenue: is.totalRevenue,
    expenses: is.totalExpenses + is.totalCogs,
    grossProfit: is.grossProfit,
    netProfit: is.netProfit,
    cash,
    bankTotal,
    accountsReceivable: arTotal,
    accountsPayable: apTotal,
    loansPayable: debtPayable,
    loansReceivable: debtReceivable,
    totalAssets: Object.values(balances).filter((b) => b.type === 'ASSET').reduce((s, b) => s + (b.category === 'ACC_DEP' ? -Math.abs(b.balance) : b.balance), 0),
    totalLiabilities: Object.values(balances).filter((b) => b.type === 'LIABILITY').reduce((s, b) => s + b.balance, 0),
    equityNow: isAll.netProfit,
    inventoryValue,
    consignmentValue: consignment,
    equity: Object.values(balances).filter((b) => b.type === 'EQUITY' && b.category !== 'RETAINED').reduce((s, b) => s + (b.category === 'DRAWINGS' ? -Math.abs(b.balance) : b.balance), 0) + isAll.netProfit,
  };

  // ---- charts ----
  const months = monthsBetween(period.from, period.to).slice(-12);
  const entries = await db.journalEntry.findMany({
    where: { status: 'POSTED', date: { gte: period.from, lte: period.to } },
    include: { lines: true },
  });
  const accounts = await db.account.findMany();
  const accById = new Map(accounts.map((a) => [a.id, a]));

  const monthly = months.map((mk) => {
    const { from, to } = monthRange(mk);
    let revenue = 0;
    let cogs = 0;
    let expenses = 0;
    for (const e of entries) {
      if (e.date < from || e.date > to) continue;
      if (divisionFilter && e.divisionId !== divisionFilter && e.divisionScope === 'DIVISION') continue;
      for (const l of e.lines) {
        const a = accById.get(l.accountId);
        if (!a) continue;
        if (categoryFilter && a.code !== categoryFilter && a.type !== 'REVENUE' && a.type !== 'EXPENSE') continue;
        if (a.type === 'REVENUE') revenue += n(l.creditCents) - n(l.debitCents);
        if (a.category === 'COGS') cogs += n(l.debitCents) - n(l.creditCents);
        if (a.type === 'EXPENSE' && a.category !== 'COGS') expenses += n(l.debitCents) - n(l.creditCents);
      }
    }
    return { month: mk, revenue, expenses: expenses + cogs, profit: revenue - expenses - cogs };
  });

  // revenue by division (period)
  const divisions = await db.division.findMany();
  const revenueByDivision = is.divisionBreakdown.map((d) => ({ name: d.name, value: d.revenue, net: d.netProfit }));
  // expense breakdown (period, top 10)
  const expenseBreakdown = is.expenses
    .map((x) => ({ name: x.name, value: x.amount }))
    .concat(is.cogs.map((x) => ({ name: x.name, value: x.amount })))
    .filter((x) => x.value > 0)
    .sort((a, b) => b.value - a.value)
    .slice(0, 10);

  // cash flow (by month, net cash movement)
  const cashMonthly = months.map((mk) => {
    const { from, to } = monthRange(mk);
    let net = 0;
    for (const e of entries) {
      if (e.date < from || e.date > to) continue;
      for (const l of e.lines) {
        if (l.bankAccountId) net += n(l.debitCents) - n(l.creditCents);
      }
    }
    return { month: mk, net };
  });

  // sales performance: monthly sales totals + top species
  const sales = await db.sale.findMany({ where: { status: 'POSTED', date: { gte: period.from, lte: period.to } } });
  const saleLines = await db.saleLine.findMany();
  const saleById = new Map(sales.map((s) => [s.id, s]));
  const speciesList = await db.fishSpecies.findMany();
  const speciesById = new Map(speciesList.map((s) => [s.id, s.name]));
  const salesByMonth = months.map((mk) => {
    const { from, to } = monthRange(mk);
    const rows = sales.filter((s) => s.date >= from && s.date <= to);
    return { month: mk, count: rows.length, revenue: rows.reduce((s, r) => s + n(r.totalCents), 0) };
  });
  const speciesSales = new Map<string, { kg: number; revenue: number }>();
  for (const sl of saleLines) {
    const s = saleById.get(sl.saleId);
    if (!s || s.status !== 'POSTED') continue;
    if (s.date < period.from || s.date > period.to) continue;
    const key = speciesById.get(sl.speciesId) ?? sl.speciesId;
    const cur = speciesSales.get(key) ?? { kg: 0, revenue: 0 };
    cur.kg += sl.weightG;
    cur.revenue += n(sl.lineTotalCents);
    speciesSales.set(key, cur);
  }
  const salesPerformance = {
    byMonth: salesByMonth,
    bySpecies: [...speciesSales.entries()].map(([name, v]) => ({ name, kg: v.kg, revenue: v.revenue })).sort((a, b) => b.revenue - a.revenue),
  };

  // recent transactions
  const recentTransactions = await db.transaction.findMany({
    where: { status: { in: ['POSTED', 'DRAFT'] } },
    orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
    take: 8,
  });

  // upcoming loan repayments (next 60 days)
  const horizon = new Date(today.getTime() + 60 * 86400000);
  const upcomingInstallments = (await db.loanInstallment.findMany({ where: { status: { in: ['PENDING', 'PARTIAL', 'OVERDUE'] } } }))
    .filter((i) => i.dueDate <= horizon)
    .sort((a, b) => a.dueDate.getTime() - b.dueDate.getTime())
    .slice(0, 8);
  const loanById = new Map(loans.map((l) => [l.id, l]));
  const upcomingLoanRepayments = upcomingInstallments.map((i) => {
    const l = loanById.get(i.loanId);
    return {
      dueDate: i.dueDate,
      loanNo: l?.loanNo ?? '?',
      counterparty: l?.counterparty ?? '?',
      principal: i.principalCents - i.paidPrincipalCents,
      interest: i.interestCents - i.paidInterestCents,
      overdue: i.dueDate < today,
    };
  });

  // outstanding agent settlements
  const shipments = await db.shipment.findMany({ where: { status: 'SETTLED', outstandingCents: { gt: 0 } } });
  const custById = new Map((await db.customer.findMany()).map((c) => [c.id, c]));
  const outstandingSettlements = shipments
    .map((s) => ({ shipNo: s.shipNo, agent: custById.get(s.agentId)?.name ?? '?', outstanding: s.outstandingCents, dueDate: s.dueDate, overdue: s.dueDate ? s.dueDate < today : false }))
    .sort((a, b) => Number(b.overdue) - Number(a.overdue));

  // ---- Financial Control Centre ----
  const settings = await db.settings.findUnique({ where: { id: 'main' } });
  const arOverdueDays = settings?.arOverdueDays ?? 30;
  const controlCentre: { key: string; label: string; count: number; items: { label: string; detail: string; link: string }[] }[] = [];

  // 1. overdue customer payments (open credit sales past due)
  const openSales = await db.sale.findMany({ where: { status: 'POSTED', onCreditCents: { gt: 0 } } });
  const overdueAR = openSales
    .map((s) => ({ ...s, open: n(s.onCreditCents) - n(s.allocatedCents) }))
    .filter((s) => s.open > 0 && (s.dueDate ? s.dueDate < today : Date.now() - s.date.getTime() > arOverdueDays * 86400000));
  controlCentre.push({
    key: 'ar',
    label: 'Overdue customer payments',
    count: overdueAR.length,
    items: overdueAR.slice(0, 10).map((s) => ({
      label: `${custById.get(s.customerId)?.name ?? 'Customer'} — ${s.saleNo}`,
      detail: `Open MVR ${(s.open / 100).toFixed(2)}${s.dueDate ? `, due ${s.dueDate.toISOString().slice(0, 10)}` : ''}`,
      link: 'sales',
    })),
  });

  // 2. overdue agent settlements (unsettled shipments past due + outstanding after settlement)
  const unsettledShipments = await db.shipment.findMany({ where: { status: 'DISPATCHED' } });
  const overdueAgent = unsettledShipments.filter((s) => s.dueDate && s.dueDate < today).concat(shipments.filter((s) => s.dueDate && s.dueDate < today && s.outstandingCents > 0));
  controlCentre.push({
    key: 'agents',
    label: 'Overdue agent settlements',
    count: overdueAgent.length,
    items: overdueAgent.slice(0, 10).map((s) => ({
      label: `${s.shipNo} — ${custById.get(s.agentId)?.name ?? 'Agent'}`,
      detail: s.status === 'DISPATCHED' ? 'Not settled yet' : `Outstanding MVR ${(n(s.outstandingCents) / 100).toFixed(2)}`,
      link: 'shipments',
    })),
  });

  // 3. upcoming loan installments (next 30 days, incl. overdue)
  const horizon30 = new Date(today.getTime() + 30 * 86400000);
  const allOpenInstallments = await db.loanInstallment.findMany({ where: { status: { in: ['PENDING', 'PARTIAL', 'OVERDUE'] } } });
  const upcomingLoans = allOpenInstallments.filter((i) => i.dueDate <= horizon30);
  controlCentre.push({
    key: 'loans',
    label: 'Upcoming loan installments',
    count: upcomingLoans.length,
    items: upcomingLoans.slice(0, 10).map((i) => ({
      label: `${loanById.get(i.loanId)?.loanNo ?? '?'} — ${loanById.get(i.loanId)?.counterparty ?? '?'}`,
      detail: `Due ${i.dueDate.toISOString().slice(0, 10)}: MVR ${((n(i.principalCents) - n(i.paidPrincipalCents) + n(i.interestCents) - n(i.paidInterestCents)) / 100).toFixed(2)}`,
      link: 'loans',
    })),
  });

  // 4. unpaid supplier invoices (open AP older than notifySupplierDays)
  const supplierHorizon = new Date(today.getTime() - (settings?.notifySupplierDays ?? 7) * 86400000);
  const openCreditTx = await db.transaction.findMany({ where: { status: 'POSTED', method: 'Credit', supplierId: { not: null } } });
  const apAllocations = await db.allocation.findMany({ where: { kind: 'AP' } });
  const apAllocByTx = new Map<string, number>();
  for (const a of apAllocations) if (a.txId) apAllocByTx.set(a.txId, (apAllocByTx.get(a.txId) ?? 0) + n(a.amountCents));
  const unpaidSupplier = openCreditTx
    .map((t) => ({ ...t, amountCents: n(t.amountCents), open: n(t.amountCents) - (apAllocByTx.get(t.id) ?? 0) }))
    .filter((t) => t.open > 0 && t.date <= supplierHorizon);
  controlCentre.push({
    key: 'ap',
    label: 'Unpaid supplier invoices',
    count: unpaidSupplier.length,
    items: unpaidSupplier.slice(0, 10).map((t) => ({
      label: t.description.slice(0, 60),
      detail: `Open MVR ${(t.open / 100).toFixed(2)} — ${t.ref}`,
      link: 'customers-suppliers',
    })),
  });

  // 5. unreconciled bank transactions (statement lines without a match)
  const unmatchedStmt = await db.statementLine.findMany({ where: { matchedLineId: null } });
  controlCentre.push({
    key: 'bank',
    label: 'Unreconciled bank statement lines',
    count: unmatchedStmt.length,
    items: unmatchedStmt.slice(0, 10).map((s) => ({
      label: s.description || '(no description)',
      detail: `${s.date.toISOString().slice(0, 10)} — MVR ${(n(s.amountCents) / 100).toFixed(2)}`,
      link: 'bank',
    })),
  });

  // 6. missing receipts (posted transactions requiring documents, none attached)
  const docs = await db.document.findMany({ where: { transactionId: { not: null } }, select: { transactionId: true } });
  const docTxIds = new Set(docs.map((d) => d.transactionId));
  const missingReceipts = (await db.transaction.findMany({ where: { status: 'POSTED', requiresDoc: true } })).filter((t) => !docTxIds.has(t.id));
  controlCentre.push({
    key: 'docs',
    label: 'Missing receipts / documents',
    count: missingReceipts.length,
    items: missingReceipts.slice(0, 10).map((t) => ({
      label: t.description.slice(0, 60),
      detail: `${t.ref} — ${t.date.toISOString().slice(0, 10)}`,
      link: 'documents',
    })),
  });

  // 7. recurring payments due (next 14 days) + variable rules needing amounts
  const recurringDue = await db.recurringTx.findMany({ where: { isActive: true } });
  const recurringRuns = await db.recurringRun.findMany();
  const pendingDrafts = await db.transaction.findMany({ where: { status: 'DRAFT' } });
  const draftTxIds = new Set(pendingDrafts.map((t) => t.id));
  const dueSoon = recurringDue.filter((r) => r.nextRun <= new Date(today.getTime() + 14 * 86400000) && !(r.endDate && r.nextRun > r.endDate));
  const variablePending = recurringDue.filter((r) => r.amountMode === 'VARIABLE');
  const recurringGenerated = recurringRuns.filter((r) => r.transactionId && draftTxIds.has(r.transactionId)).length;
  controlCentre.push({
    key: 'recurring',
    label: 'Recurring payments due',
    count: dueSoon.length + variablePending.length + recurringGenerated,
    items: [
      ...dueSoon.slice(0, 6).map((r) => ({ label: r.name, detail: `Next run ${r.nextRun.toISOString().slice(0, 10)}`, link: 'recurring' })),
      ...variablePending.slice(0, 4).map((r) => ({ label: r.name, detail: 'Needs an amount to be entered', link: 'recurring' })),
    ].concat(recurringGenerated > 0 ? [{ label: 'Generated drafts awaiting review', detail: `${recurringGenerated} draft(s) ready to post`, link: 'transactions' }] : []),
  });

  // 8. low inventory
  const lowStockKg = (settings?.lowStockKg ?? 50) * 1000;
  const movesAll = await db.inventoryMove.findMany();
  const everStocked = new Set(movesAll.map((m) => m.speciesId));
  const lowSpecies = inv.filter((i) => i.weightG < lowStockKg && (everStocked.has(i.speciesId) || i.weightG > 0));
  controlCentre.push({
    key: 'inventory',
    label: 'Low inventory',
    count: lowSpecies.length,
    items: lowSpecies.slice(0, 10).map((i) => ({
      label: i.name,
      detail: `${(i.weightG / 1000).toFixed(1)} kg on hand`,
      link: 'inventory',
    })),
  });

  return ok({
    period: { label: preset.label, from: preset.from, to: preset.to },
    kpis,
    charts: {
      monthly,
      cashMonthly,
      revenueByDivision,
      expenseBreakdown,
      salesPerformance,
    },
    lists: {
      recentTransactions,
      outstandingSettlements,
      upcomingLoanRepayments,
    },
    controlCentre,
  });
});
