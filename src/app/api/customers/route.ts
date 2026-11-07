import { NextRequest } from 'next/server';
import { guard, ok, ApiError } from '@/server/api';
import { db } from '@/lib/db';
import { getARByCustomer } from '@/server/reports/ledger';
import { n } from '@/lib/bigmoney';

// GET /api/customers — list + live AR balances
// POST /api/customers — create
export const GET = guard(async () => {
  const rows = await db.customer.findMany({ orderBy: { name: 'asc' } });
  const ar = await getARByCustomer();
  const arById = new Map(ar.map((a) => [a.id, a.balanceCents]));
  const shipmentsOutstanding = new Map<string, number>();
  for (const s of await db.shipment.findMany({ where: { status: 'SETTLED', outstandingCents: { gt: 0 } } })) {
    shipmentsOutstanding.set(s.agentId, (shipmentsOutstanding.get(s.agentId) ?? 0) + n(s.outstandingCents));
  }
  return ok({
    rows: rows.map((c) => ({
      ...c,
      balanceCents: (arById.get(c.id) ?? 0),
      agentOutstandingCents: shipmentsOutstanding.get(c.id) ?? 0,
    })),
  });
});

export const POST = guard(async (req: NextRequest) => {
  const body = await req.json().catch(() => null);
  const name = String(body?.name ?? '').trim();
  if (!name) throw new ApiError('Customer name is required.');
  const type = ['LOCAL', 'WHOLESALE', 'AGENT'].includes(body?.type) ? body.type : 'LOCAL';
  const code = 'C' + String(await db.customer.count() + 1).padStart(3, '0');
  const row = await db.customer.create({
    data: {
      code,
      name,
      type,
      phone: String(body?.phone ?? ''),
      address: String(body?.address ?? ''),
      notes: String(body?.notes ?? ''),
    },
  });
  return ok(row, 201);
});
