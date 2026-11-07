import { NextRequest } from 'next/server';
import { guard, ok, ApiError } from '@/server/api';
import { db } from '@/lib/db';
import { resolvePreset } from '@/lib/dates';
import { getTrialBalance, getGeneralLedger, getARByCustomer, getAPBySupplier, getInventoryValuation, getLoanBalances } from '@/server/reports/ledger';
import { getBalanceSheet, getCashFlow, getEquityStatement, getIncomeStatement } from '@/server/reports/statements';
import { n } from '@/lib/bigmoney';

// GET /api/statements?type=income|balance|cash-flow|equity|trial|gl|ar|ap|loans|inventory|assets&from=&to=&accountId=
export const GET = guard(async (req: NextRequest) => {
  const u = new URL(req.url);
  const type = u.searchParams.get('type') ?? 'income';
  const presetId = u.searchParams.get('preset') ?? 'this-year';
  const customFrom = u.searchParams.get('from');
  const customTo = u.searchParams.get('to');
  const preset = resolvePreset(presetId) ?? resolvePreset('this-year')!;
  const from = customFrom ? new Date(customFrom) : preset.from;
  const to = customTo ? new Date(customTo) : preset.to;
  const period = { from, to };

  switch (type) {
    case 'income':
      return ok(await getIncomeStatement(period));
    case 'balance':
      return ok(await getBalanceSheet(to));
    case 'cash-flow':
      return ok(await getCashFlow(period));
    case 'equity':
      return ok(await getEquityStatement(period));
    case 'trial':
      return ok(await getTrialBalance(period));
    case 'gl': {
      const accountId = u.searchParams.get('accountId');
      if (!accountId) throw new ApiError('accountId is required for the general ledger.');
      return ok(await getGeneralLedger(accountId, period));
    }
    case 'ar': {
      const ar = await getARByCustomer();
      const sales = await db.sale.findMany({ where: { status: 'POSTED', onCreditCents: { gt: 0 } } });
      const custById = new Map((await db.customer.findMany()).map((c) => [c.id, c]));
      const openSales = sales.map((s) => ({
        saleNo: s.saleNo,
        customer: custById.get(s.customerId)?.name ?? '?',
        date: s.date,
        dueDate: s.dueDate,
        total: n(s.totalCents),
        open: Math.max(n(s.onCreditCents) - n(s.allocatedCents), 0),
        overdue: s.dueDate ? s.dueDate < new Date() : false,
      })).filter((s) => s.open > 0);
      return ok({ byCustomer: ar, openSales });
    }
    case 'ap': {
      const ap = await getAPBySupplier();
      const txs = await db.transaction.findMany({ where: { status: 'POSTED', method: 'Credit', supplierId: { not: null } } });
      const allocations = await db.allocation.findMany({ where: { kind: 'AP' } });
      const allocByTx = new Map<string, number>();
      for (const a of allocations) if (a.txId) allocByTx.set(a.txId, (allocByTx.get(a.txId) ?? 0) + n(a.amountCents));
      const supById = new Map((await db.supplier.findMany()).map((s) => [s.id, s]));
      const openTx = txs.map((t) => ({
        ref: t.ref,
        supplier: supById.get(t.supplierId ?? '')?.name ?? '?',
        date: t.date,
        description: t.description,
        amount: n(t.amountCents),
        open: Math.max(n(t.amountCents) - (allocByTx.get(t.id) ?? 0), 0),
      })).filter((t) => t.open > 0);
      return ok({ bySupplier: ap, openTransactions: openTx });
    }
    case 'loans': {
      const loans = await getLoanBalances();
      return ok({ rows: loans });
    }
    case 'inventory':
      return ok({ valuation: await getInventoryValuation() });
    case 'assets': {
      const assets = await db.asset.findMany();
      const depRuns = await db.depRun.findMany();
      return ok({
        rows: assets.map((a) => {
          const accum = depRuns.filter((r) => r.assetId === a.id).reduce((s, r) => s + n(r.amountCents), 0);
          return { ...a, accumDepCents: accum, bookValueCents: n(a.costCents) - accum };
        }),
      });
    }
    default:
      throw new ApiError('Unknown statement type.');
  }
});
