import { NextRequest } from 'next/server';
import { guard, ok, ApiError } from '@/server/api';
import { db } from '@/lib/db';
import { submitEntry } from '@/server/posting/dispatch';
import { getIncomeStatement } from '@/server/reports/statements';
import { resolvePreset } from '@/lib/dates';

// GET /api/expenses — expense view: transactions of type EXPENSE (+ depreciation etc.)
// plus period totals by account.
export const GET = guard(async (req: NextRequest) => {
  const u = new URL(req.url);
  const presetId = u.searchParams.get('preset') ?? 'this-year';
  const preset = resolvePreset(presetId) ?? resolvePreset('this-year')!;
  const is = await getIncomeStatement({ from: preset.from, to: preset.to });

  const page = Math.max(1, parseInt(u.searchParams.get('page') ?? '1', 10) || 1);
  const pageSize = Math.min(200, Math.max(5, parseInt(u.searchParams.get('pageSize') ?? '50', 10) || 50));
  const q = (u.searchParams.get('q') ?? '').toLowerCase();
  const where: Record<string, unknown> = {
    status: 'POSTED',
    OR: [{ type: 'EXPENSE' }, { type: 'INVENTORY_SPOILAGE' }, { type: 'BANK_CHARGE' }],
  };
  if (q) {
    (where as Record<string, unknown>).AND = [
      {
        OR: [
          { description: { contains: q } },
          { ref: { contains: q } },
          { externalRef: { contains: q } },
        ],
      },
    ];
  }
  const total = await db.transaction.count({ where });
  const rows = await db.transaction.findMany({ where, orderBy: { date: 'desc' }, skip: (page - 1) * pageSize, take: pageSize });
  const accounts = await db.account.findMany();
  const accById = new Map(accounts.map((a) => [a.id, a]));
  const divisions = await db.division.findMany();
  const divById = new Map(divisions.map((d) => [d.id, d]));

  return ok({
    period: { label: preset.label, from: preset.from, to: preset.to },
    byAccount: [...is.expenses.map((e) => ({ name: e.name, amount: e.amount })), ...is.cogs.map((c) => ({ name: c.name, amount: c.amount }))].filter((x) => x.amount !== 0),
    rows: rows.map((t) => ({
      ...t,
      accountName: t.category ? accById.get(t.category)?.name : null,
      divisionName: t.divisionId ? divById.get(t.divisionId)?.name ?? null : t.divisionScope === 'SHARED' ? 'Shared' : 'Head office',
    })),
    total,
    page,
    pageSize,
  });
});

// POST /api/expenses — record an expense through the posting engine
export const POST = guard(async (req: NextRequest, { session }) => {
  const body = await req.json().catch(() => null);
  if (!body?.payload) throw new ApiError('payload is required (see daily-entry EXPENSE).');
  try {
    const res = await submitEntry('EXPENSE', body.payload, {
      actor: session?.user?.email ?? session?.email ?? 'admin',
      draft: body.draft === true,
    });
    return ok(res, 201);
  } catch (e) {
    throw new ApiError(e instanceof Error ? e.message : 'Expense failed.', 400);
  }
});
