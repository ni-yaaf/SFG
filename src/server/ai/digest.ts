import { db } from '@/lib/db';
import { fmtMVR } from '@/lib/money';
import { getAccountBalances, getARByCustomer, getAPBySupplier, getInventoryValuation, getLoanBalances } from '@/server/reports/ledger';
import { getBalanceSheet, getCashFlow, getIncomeStatement } from '@/server/reports/statements';
import { n } from '@/lib/bigmoney';

// SFG — the ONLY data the AI analyst ever sees: a verified digest computed
// from the posted ledger at request time. The AI cannot query the database,
// cannot modify anything, and cannot invent figures outside this digest.

export async function buildDigest(): Promise<string> {
  const today = new Date();
  const thisMonth = { from: new Date(today.getFullYear(), today.getMonth(), 1), to: today };
  const lastMonthFrom = new Date(today.getFullYear(), today.getMonth() - 1, 1);
  const lastMonth = { from: lastMonthFrom, to: new Date(today.getFullYear(), today.getMonth(), 0, 23, 59, 59) };
  const ytd = { from: new Date(today.getFullYear(), 0, 1), to: today };

  const [isM, isPrev, isYtd, bs, cf] = await Promise.all([
    getIncomeStatement(thisMonth),
    getIncomeStatement(lastMonth),
    getIncomeStatement(ytd),
    getBalanceSheet(today),
    getCashFlow(ytd),
  ]);
  const balances = await getAccountBalances({ to: today });
  const ar = await getARByCustomer();
  const ap = await getAPBySupplier();
  const loans = await getLoanBalances();
  const inv = await getInventoryValuation();
  const settings = await db.settings.findUnique({ where: { id: 'main' } });
  const customers = await db.customer.findMany();
  const custById = new Map(customers.map((c) => [c.id, c]));

  const shipments = await db.shipment.findMany();
  const agentLines: string[] = [];
  for (const s of shipments) {
    const agent = custById.get(s.agentId);
    if (!agent) continue;
    if (s.status === 'DISPATCHED') {
      agentLines.push(`  - ${s.shipNo} (${agent.name}): dispatched ${s.dispatchDate.toISOString().slice(0, 10)}, NOT settled, expected ${fmtMVR(n(s.expectedCents))}${s.dueDate ? `, due ${s.dueDate.toISOString().slice(0, 10)}` : ''}`);
    } else if (s.status === 'SETTLED' && s.outstandingCents > 0) {
      agentLines.push(`  - ${s.shipNo} (${agent.name}): settled, outstanding to collect ${fmtMVR(n(s.outstandingCents))}`);
    }
  }

  const topExpenses = [...isYtd.expenses, ...isYtd.cogs]
    .filter((e) => e.amount > 0)
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 8)
    .map((e) => `  - ${e.name}: ${fmtMVR(e.amount)}`)
    .join('\n');

  const overdueAR = ar.filter((a) => a.balanceCents > 0).slice(0, 8);
  const overdueInstallments = (await db.loanInstallment.findMany({ where: { status: { in: ['PENDING', 'PARTIAL'] } } })).filter((i) => i.dueDate < today);

  return `VERIFIED FINANCIAL DIGEST — ${settings?.companyName ?? 'SFG'} (computed ${today.toISOString()})
All figures are in ${settings?.currencyCode ?? 'MVR'} and come from the posted double-entry ledger. Report period references are included.

THIS MONTH (${thisMonth.from.toISOString().slice(0, 10)} to ${thisMonth.to.toISOString().slice(0, 10)}):
- Revenue: ${fmtMVR(isM.totalRevenue)} | Gross profit: ${fmtMVR(isM.grossProfit)} | Net profit: ${fmtMVR(isM.netProfit)}
PREVIOUS MONTH (${lastMonth.from.toISOString().slice(0, 10)} to ${lastMonth.to.toISOString().slice(0, 10)}):
- Revenue: ${fmtMVR(isPrev.totalRevenue)} | Gross profit: ${fmtMVR(isPrev.grossProfit)} | Net profit: ${fmtMVR(isPrev.netProfit)}
YEAR TO DATE:
- Revenue: ${fmtMVR(isYtd.totalRevenue)} | COGS: ${fmtMVR(isYtd.totalCogs)} | Expenses: ${fmtMVR(isYtd.totalExpenses)} | Net profit: ${fmtMVR(isYtd.netProfit)}
- Largest expenses YTD:
${topExpenses || '  (none)'}

BALANCE SHEET (as of ${today.toISOString().slice(0, 10)}):
- Cash + bank balances: ${fmtMVR(Object.values(balances).filter((b) => b.category === 'CASH' || b.category === 'BANK').reduce((s, b) => s + b.balance, 0))}
- Accounts receivable (owed to us): ${fmtMVR(ar.reduce((s, a) => s + Math.max(a.balanceCents, 0), 0))}
- Fish inventory value: ${fmtMVR(inv.reduce((s, i) => s + i.valueCents, 0))} | Fish with agents (consignment): ${fmtMVR(balances['1250']?.balance ?? 0)}
- Loans receivable: ${fmtMVR(loans.filter((l) => l.direction === 'RECEIVABLE').reduce((s, l) => s + Math.max(l.remainingPrincipalCents, 0), 0))}
- Total assets: ${fmtMVR(bs.totalAssets)} | Total liabilities: ${fmtMVR(bs.totalLiabilities)} | Total equity: ${fmtMVR(bs.totalEquity)}
- Balance check (assets − liabilities − equity): ${fmtMVR(bs.check)} (must be zero)

PAYABLES & DEBT:
- Accounts payable (we owe suppliers): ${fmtMVR(ap.reduce((s, a) => s + Math.max(a.balanceCents, 0), 0))}
- Loans payable outstanding: ${fmtMVR(loans.filter((l) => l.direction === 'PAYABLE').reduce((s, l) => s + Math.max(l.remainingPrincipalCents, 0), 0))}
- Loan installments overdue now: ${overdueInstallments.length ? overdueInstallments.map((i) => `${fmtMVR(n(i.principalCents) - n(i.paidPrincipalCents) + n(i.interestCents) - n(i.paidInterestCents))} due ${i.dueDate.toISOString().slice(0, 10)}`).join('; ') : 'none'}

RECEIVABLES DETAIL (top, by customer):
${overdueAR.map((a) => `  - ${a.name} (${a.type.toLowerCase()}): ${fmtMVR(a.balanceCents)}`).join('\n') || '  (none open)'}

AGENT SHIPMENTS:
${agentLines.join('\n') || '  (no open shipments)'}

INVENTORY (species on hand):
${inv.map((i) => `  - ${i.name}: ${(i.weightG / 1000).toFixed(1)} kg @ ${fmtMVR(i.avgCentsPerKg)}/kg = ${fmtMVR(i.valueCents)}`).join('\n') || '  (empty)'}

CASH FLOW YTD (net change): ${fmtMVR(cf.netChange)} (opening ${fmtMVR(cf.opening)}, closing ${fmtMVR(cf.closing)})

DIVISION PERFORMANCE (YTD, net profit; shared expenses allocated by configured %):
${isYtd.divisionBreakdown.map((d) => `  - ${d.name}: revenue ${fmtMVR(d.revenue)}, net ${fmtMVR(d.netProfit)}`).join('\n')}

DATA GAPS: ${isYtd.totalRevenue === 0 ? 'No revenue recorded yet this year — state clearly when metrics are unavailable.' : 'None known at digest time.'}`;
}
