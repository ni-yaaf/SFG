import { db } from '@/lib/db';
import { getAccountBalances, getARByCustomer, getAPBySupplier, getInventoryValuation, getLoanBalances } from './ledger';
import { getBalanceSheet, getIncomeStatement, type Period } from './statements';
import { n } from '@/lib/bigmoney';

// SFG — analytics. Every metric returns `null` when the required inputs are
// missing; the UI renders "N/A — insufficient data" in that case. No metric
// is ever fabricated.

export interface MetricRow {
  group: string;
  label: string;
  value: string | null;
  hint?: string;
  raw?: number | null;
}

function na(v: number | null, fmt: (n: number) => string): string | null {
  return v === null || !isFinite(v) ? null : fmt(v);
}

export async function getAnalytics(p: Period): Promise<{ metrics: MetricRow[]; comparisons: { label: string; current: number; previous: number | null }[] }> {
  const is = await getIncomeStatement(p);
  const bs = await getBalanceSheet(p.to);
  const ar = await getARByCustomer();
  const ap = await getAPBySupplier();
  const loans = await getLoanBalances();
  const inv = await getInventoryValuation();
  const balances = await getAccountBalances({ to: p.to });

  const cash = Object.values(balances)
    .filter((b) => b.category === 'CASH' || b.category === 'BANK')
    .reduce((s, b) => s + b.balance, 0);
  const inventoryValue = inv.reduce((s, i) => s + i.valueCents, 0);
  const arTotal = ar.reduce((s, a) => s + Math.max(a.balanceCents, 0), 0);
  const apTotal = ap.reduce((s, a) => s + Math.max(a.balanceCents, 0), 0);
  const debtPayable = loans.filter((l) => l.direction === 'PAYABLE').reduce((s, l) => s + Math.max(l.remainingPrincipalCents, 0), 0);
  const debtReceivable = loans.filter((l) => l.direction === 'RECEIVABLE').reduce((s, l) => s + Math.max(l.remainingPrincipalCents, 0), 0);

  // current assets / liabilities
  const currentAssets =
    cash + inventoryValue + arTotal + (balances['1250']?.balance ?? 0) + (balances['1260']?.balance ?? 0) + debtReceivable;
  const currentLiabilities = apTotal + debtPayable;

  const metrics: MetricRow[] = [
    // profitability
    { group: 'Profitability', label: 'Gross profit margin', raw: is.margins.grossPct, value: na(is.margins.grossPct, (n) => `${n.toFixed(1)}%`), hint: 'Gross profit / revenue' },
    { group: 'Profitability', label: 'Net profit margin', raw: is.margins.netPct, value: na(is.margins.netPct, (n) => `${n.toFixed(1)}%`), hint: 'Net profit / revenue' },
    {
      group: 'Profitability',
      label: 'Return on assets',
      raw: bs.totalAssets > 0 ? (is.netProfit / bs.totalAssets) * 100 : null,
      value: bs.totalAssets > 0 ? `${((is.netProfit / bs.totalAssets) * 100).toFixed(1)}%` : null,
      hint: 'Net profit / total assets',
    },
    {
      group: 'Profitability',
      label: 'Return on equity',
      raw: bs.totalEquity > 0 ? (is.netProfit / bs.totalEquity) * 100 : null,
      value: bs.totalEquity > 0 ? `${((is.netProfit / bs.totalEquity) * 100).toFixed(1)}%` : null,
      hint: 'Net profit / total equity',
    },
    // liquidity
    {
      group: 'Liquidity',
      label: 'Current ratio',
      raw: currentLiabilities > 0 ? currentAssets / currentLiabilities : null,
      value: currentLiabilities > 0 ? (currentAssets / currentLiabilities).toFixed(2) : currentAssets > 0 ? '∞ (no current liabilities)' : null,
      hint: 'Current assets / current liabilities',
    },
    { group: 'Liquidity', label: 'Working capital', raw: currentAssets - currentLiabilities, value: `MVR ${((currentAssets - currentLiabilities) / 100).toFixed(2)}`, hint: 'Current assets − current liabilities' },
    { group: 'Liquidity', label: 'Cash position', raw: cash, value: `MVR ${(cash / 100).toFixed(2)}`, hint: 'Cash + all bank balances' },
    // debt
    {
      group: 'Debt',
      label: 'Debt-to-equity',
      raw: bs.totalEquity !== 0 ? debtPayable / bs.totalEquity : null,
      value: bs.totalEquity !== 0 ? (debtPayable / bs.totalEquity).toFixed(2) : debtPayable > 0 ? 'N/A (no equity base)' : '0.00',
      hint: 'Outstanding debt / equity',
    },
    { group: 'Debt', label: 'Total outstanding debt (payable)', raw: debtPayable, value: `MVR ${(debtPayable / 100).toFixed(2)}` },
    { group: 'Debt', label: 'Loans receivable', raw: debtReceivable, value: `MVR ${(debtReceivable / 100).toFixed(2)}` },
    {
      group: 'Debt',
      label: 'Repayment obligations (next 90 days)',
      raw: null,
      value: await (async () => {
        const horizon = new Date();
        horizon.setDate(horizon.getDate() + 90);
        const inst = await db.loanInstallment.findMany({ where: { status: { in: ['PENDING', 'PARTIAL', 'OVERDUE'] } } });
        const due = inst.filter((i) => i.dueDate <= horizon);
        const total = due.reduce((s, i) => s + (n(i.principalCents) - n(i.paidPrincipalCents)) + (n(i.interestCents) - n(i.paidInterestCents)), 0);
        return `MVR ${(total / 100).toFixed(2)}`;
      })(),
    },
  ];

  // operations metrics
  const trips = await db.fishingTrip.findMany({ where: { status: 'POSTED' } });
  const tripCatchWeights = trips.reduce((s, t) => s + t.totalWeightG, 0);
  const tripCosts = trips.reduce((s, t) => s + n(t.fuelCents) + n(t.otherCents), 0);
  const profitBySpeciesMap = new Map<string, { revenue: number; cost: number }>();
  const saleLines = await db.saleLine.findMany();
  const sales = await db.sale.findMany({ where: { status: 'POSTED' } });
  const saleById = new Map(sales.map((s) => [s.id, s]));
  const species = await db.fishSpecies.findMany();
  const speciesById = new Map(species.map((s) => [s.id, s.name]));
  const moves = await db.inventoryMove.findMany();
  for (const sl of saleLines) {
    const sale = saleById.get(sl.saleId);
    if (!sale || sale.status !== 'POSTED') continue;
    const key = speciesById.get(sl.speciesId) ?? sl.speciesId;
    const cur = profitBySpeciesMap.get(key) ?? { revenue: 0, cost: 0 };
    cur.revenue += n(sl.lineTotalCents);
    profitBySpeciesMap.set(key, cur);
  }
  // cost by species from the COGS moves recorded at sale time
  const bySpeciesCost = new Map<string, number>();
  for (const m of moves) {
    if (m.refType === 'SALE') {
      const key = speciesById.get(m.speciesId) ?? m.speciesId;
      bySpeciesCost.set(key, (bySpeciesCost.get(key) ?? 0) + n(m.totalCostCents));
    }
  }
  const speciesRows = [...profitBySpeciesMap.keys()].map((k) => {
    const rev = profitBySpeciesMap.get(k)!.revenue;
    const cost = bySpeciesCost.get(k) ?? 0;
    return { species: k, revenue: rev, cost, profit: rev - cost };
  }).sort((a, b) => b.profit - a.profit);

  const totalCogsSales = moves.filter((m) => m.refType === 'SALE').reduce((s, m) => s + n(m.totalCostCents), 0);

  const spoilG = moves.filter((m) => m.direction === 'SPOIL').reduce((s, m) => s + m.weightG, 0);
  const inG = moves.filter((m) => m.direction === 'IN').reduce((s, m) => s + m.weightG, 0);
  const spoilagePct = inG > 0 ? (spoilG / inG) * 100 : null;

  // inventory turnover (annualised): COGS / inventory value
  const shipments = await db.shipment.findMany();
  const settled = shipments.filter((s) => s.status === 'SETTLED');
  const agentPerf = settled.length
    ? {
        expected: settled.reduce((s, x) => s + n(x.expectedCents), 0),
        actual: settled.reduce((s, x) => s + n(x.actualCents ?? 0), 0),
        outstanding: settled.reduce((s, x) => s + n(x.outstandingCents), 0),
      }
    : null;

  metrics.push(
    { group: 'Operations', label: 'Cost per kg (trips, weighted)', raw: tripCatchWeights > 0 ? Math.round(tripCosts / (tripCatchWeights / 1000)) : null, value: tripCatchWeights > 0 ? `MVR ${(tripCosts / (tripCatchWeights / 1000)).toFixed(2)}/kg` : null, hint: 'Total trip costs / total catch weight' },
    { group: 'Operations', label: 'Average profit per fishing trip', raw: trips.length ? Math.round((is.totalRevenue - is.totalCogs) / Math.max(trips.length, 0)) : null, value: trips.length ? `MVR ${(((is.totalRevenue - is.totalCogs) / trips.length) / 100).toFixed(2)}` : null, hint: 'Gross profit / number of trips (period)' },
    {
      group: 'Operations',
      label: 'Inventory turnover (annualised)',
      raw: inventoryValue > 0 ? (totalCogsSales / inventoryValue) * 12 : null,
      value: inventoryValue > 0 ? `${(((totalCogsSales / inventoryValue) || 0) * 12).toFixed(2)}×` : null,
      hint: 'Cost of fish sold / inventory value',
    },
    { group: 'Operations', label: 'Spoilage percentage', raw: spoilagePct, value: spoilagePct === null ? null : `${spoilagePct.toFixed(1)}%`, hint: 'Spoiled weight / total inbound weight' },
    {
      group: 'Operations',
      label: 'Agent settlement performance',
      raw: agentPerf ? agentPerf.actual : null,
      value: agentPerf
        ? `${((agentPerf.actual / Math.max(agentPerf.expected, 1)) * 100).toFixed(0)}% of expected — MVR ${(agentPerf.outstanding / 100).toFixed(2)} outstanding`
        : null,
      hint: 'Actual proceeds vs expected, and outstanding settlements',
    }
  );
  for (const sr of speciesRows.slice(0, 5)) {
    metrics.push({
      group: 'Profit by species',
      label: sr.species,
      raw: sr.profit,
      value: `MVR ${(sr.profit / 100).toFixed(2)} (rev ${(sr.revenue / 100).toFixed(2)}, cost ${(sr.cost / 100).toFixed(2)})`,
    });
  }

  // comparisons: this period vs the previous equal-length period
  const span = p.to.getTime() - p.from.getTime();
  const prev = { from: new Date(p.from.getTime() - span - 1), to: new Date(p.from.getTime() - 1) };
  const isPrev = await getIncomeStatement(prev);
  const comparisons = [
    { label: 'Revenue', current: is.totalRevenue, previous: isPrev.totalRevenue },
    { label: 'Gross profit', current: is.grossProfit, previous: isPrev.grossProfit },
    { label: 'Net profit', current: is.netProfit, previous: isPrev.netProfit },
    { label: 'Expenses (incl. COGS)', current: is.totalExpenses + is.totalCogs, previous: isPrev.totalExpenses + isPrev.totalCogs },
  ];
  return { metrics, comparisons };
}
