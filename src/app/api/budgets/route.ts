import { NextRequest } from 'next/server';
import { guard, ok, ApiError } from '@/server/api';
import { db } from '@/lib/db';
import { getIncomeStatement } from '@/server/reports/statements';
import { n } from '@/lib/bigmoney';

// GET /api/budgets?year= — budget vs actual + forecast
// POST /api/budgets — upsert a budget row
export const GET = guard(async (req: NextRequest) => {
  const u = new URL(req.url);
  const year = parseInt(u.searchParams.get('year') ?? String(new Date().getFullYear()), 10);
  const budgets = await db.budget.findMany({ where: { year } });
  const accounts = await db.account.findMany();
  const accById = new Map(accounts.map((a) => [a.id, a]));
  const divisions = await db.division.findMany();
  const divById = new Map(divisions.map((d) => [d.id, d]));

  // actuals for the year
  const is = await getIncomeStatement({ from: new Date(year, 0, 1), to: new Date(year, 11, 31, 23, 59, 59) });
  const actualByAccount = new Map<string, number>();
  for (const item of [...is.revenue, ...is.cogs, ...is.expenses]) {
    actualByAccount.set(item.code, (actualByAccount.get(item.code) ?? 0) + item.amount);
  }

  const rows = budgets.map((b) => {
    const acc = accById.get(b.accountId);
    const actual = actualByAccount.get(acc?.code ?? '') ?? 0;
    const target = n(b.targetCents);
    const usage = target > 0 ? (actual / target) * 100 : null;
    return {
      ...b,
      accountCode: acc?.code ?? '?',
      accountName: acc?.name ?? '?',
      type: acc?.type ?? '?',
      divisionName: b.divisionId ? divById.get(b.divisionId)?.name ?? null : null,
      actualCents: actual,
      targetCents: target,
      varianceCents: target - actual,
      usagePct: usage,
      warning: usage === null ? null : usage >= 100 ? 'exceeded' : usage >= 90 ? 'near' : null,
    };
  });

  // forecast: simple 3-month moving average of the last 6 months (per revenue & expense)
  const months: { key: string; revenue: number; expenses: number }[] = [];
  for (let m = 0; m < 6; m++) {
    const d = new Date();
    d.setMonth(d.getMonth() - m);
    const from = new Date(d.getFullYear(), d.getMonth(), 1);
    const to = new Date(d.getFullYear(), d.getMonth() + 1, 0, 23, 59, 59);
    const isM = await getIncomeStatement({ from, to });
    months.unshift({ key: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`, revenue: isM.totalRevenue, expenses: isM.totalExpenses + isM.totalCogs });
  }
  const last3 = months.slice(-3).filter((m) => m.revenue > 0 || m.expenses > 0);
  const revAvg = last3.length ? Math.round(last3.reduce((s, m) => s + m.revenue, 0) / last3.length) : 0;
  const expAvg = last3.length ? Math.round(last3.reduce((s, m) => s + m.expenses, 0) / last3.length) : 0;
  const forecast = {
    method: '3-month moving average of actuals',
    assumptions: [
      'Assumes the recent operating pattern continues with no seasonal shock.',
      'Only months with activity are averaged; empty months are ignored.',
      'Figures are estimates — clearly NOT actuals.',
    ],
    monthlyRevenue: revAvg,
    monthlyExpenses: expAvg,
    monthlyNet: revAvg - expAvg,
    basedOn: months.map((m) => m.key),
  };

  return ok({ year, rows, actualsAvailable: is.totalRevenue > 0 || is.totalExpenses > 0, forecast });
});

export const POST = guard(async (req: NextRequest) => {
  const body = await req.json().catch(() => null);
  const year = parseInt(String(body?.year ?? new Date().getFullYear()), 10);
  const accountId = String(body?.accountId ?? '');
  const targetCents = Math.max(0, Math.round(Number(body?.targetCents ?? 0)));
  const month = body?.month ? parseInt(String(body.month), 10) : null;
  const divisionId = body?.divisionId ? String(body.divisionId) : null;
  if (!accountId) throw new ApiError('accountId is required.');
  const existing = await db.budget.findFirst({ where: { year, month, divisionId, accountId } });
  if (existing) {
    await db.budget.update({ where: { id: existing.id }, data: { targetCents } });
    return ok({ updated: true, id: existing.id });
  }
  const row = await db.budget.create({ data: { year, month, divisionId, accountId, targetCents } });
  return ok(row, 201);
});

export const DELETE = guard(async (req: NextRequest) => {
  const u = new URL(req.url);
  const id = u.searchParams.get('id');
  if (!id) throw new ApiError('id is required.');
  const existing = await db.budget.findUnique({ where: { id } });
  if (!existing) throw new ApiError('Budget not found.', 404);
  await db.budget.delete({ where: { id } });
  return ok({ deleted: true });
});

