import { NextRequest } from 'next/server';
import { guard, ok, ApiError } from '@/server/api';
import { db } from '@/lib/db';
import { getAPBySupplier } from '@/server/reports/ledger';

// GET /api/suppliers — list + live AP balances
export const GET = guard(async () => {
  const rows = await db.supplier.findMany({ orderBy: { name: 'asc' } });
  const ap = await getAPBySupplier();
  const apById = new Map(ap.map((a) => [a.id, a.balanceCents]));
  return ok({ rows: rows.map((s) => ({ ...s, balanceCents: apById.get(s.id) ?? 0 })) });
});

export const POST = guard(async (req: NextRequest) => {
  const body = await req.json().catch(() => null);
  const name = String(body?.name ?? '').trim();
  if (!name) throw new ApiError('Supplier name is required.');
  const code = 'S' + String(await db.supplier.count() + 1).padStart(3, '0');
  const row = await db.supplier.create({
    data: { code, name, phone: String(body?.phone ?? ''), address: String(body?.address ?? ''), notes: String(body?.notes ?? '') },
  });
  return ok(row, 201);
});
