import { NextRequest } from 'next/server';
import { guard, ok, ApiError } from '@/server/api';
import { db } from '@/lib/db';
import { getIncomeStatement } from '@/server/reports/statements';

// GET /api/divisions — with per-division P&L (own + allocated share)
export const GET = guard(async (req: NextRequest) => {
  const u = new URL(req.url);
  const year = parseInt(u.searchParams.get('year') ?? String(new Date().getFullYear()), 10);
  const is = await getIncomeStatement({ from: new Date(year, 0, 1), to: new Date(year, 11, 31, 23, 59, 59) });
  const divisions = await db.division.findMany({ orderBy: { createdAt: 'asc' } });
  const counts = {
    transactions: await db.transaction.count({ where: { status: 'POSTED', divisionId: { not: null } } }),
  };
  const perDivision = await Promise.all(
    divisions.map(async (d) => {
      const ownTx = await db.transaction.count({ where: { status: 'POSTED', divisionId: d.id } });
      const shared = await db.transaction.count({ where: { status: 'POSTED', divisionScope: 'SHARED' } });
      return { ...d, ownTransactions: ownTx, sharedTransactions: shared };
    })
  );
  return ok({
    year,
    rows: perDivision,
    breakdown: is.divisionBreakdown,
    allocationMethod: 'Shared expenses are split across active divisions by each division\'s allocation percentage (normalised). Head-office entries are reported separately and never absorbed by a division. Consolidated statements count every entry exactly once.',
    counts,
  });
});

// POST /api/divisions — create a division
export const POST = guard(async (req: NextRequest) => {
  const body = await req.json().catch(() => null);
  const name = String(body?.name ?? '').trim();
  if (!name) throw new ApiError('Division name is required.');
  const code = String(body?.code ?? '').trim().toUpperCase() || name.slice(0, 4).toUpperCase();
  const dup = await db.division.findFirst({ where: { OR: [{ code }, { name }] } });
  if (dup) throw new ApiError('A division with that code or name already exists.');
  const row = await db.division.create({
    data: {
      code,
      name,
      description: String(body?.description ?? ''),
      allocation: Math.min(100, Math.max(0, Math.round(Number(body?.allocation ?? 100)))),
    },
  });
  return ok(row, 201);
});

// PATCH /api/divisions — update status/allocation
export const PATCH = guard(async (req: NextRequest) => {
  const body = await req.json().catch(() => null);
  const id = String(body?.id ?? '');
  const data: Record<string, unknown> = {};
  if (body?.name) data.name = String(body.name).trim();
  if (body?.description !== undefined) data.description = String(body.description);
  if (body?.status && ['ACTIVE', 'INACTIVE'].includes(body.status)) data.status = body.status;
  if (body?.allocation !== undefined) data.allocation = Math.min(100, Math.max(0, Math.round(Number(body.allocation))));
  const row = await db.division.update({ where: { id }, data });
  return ok(row);
});
