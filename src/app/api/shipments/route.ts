import { NextRequest } from 'next/server';
import { guard, ok, ApiError } from '@/server/api';
import { db } from '@/lib/db';
import { submitEntry } from '@/server/posting/dispatch';

// GET /api/shipments — shipments with lines, payments, agent names
export const GET = guard(async () => {
  const shipments = await db.shipment.findMany({ orderBy: { dispatchDate: 'desc' } });
  const ids = shipments.map((s) => s.id);
  const lines = ids.length ? await db.shipmentLine.findMany({ where: { shipmentId: { in: ids } } }) : [];
  const payments = ids.length ? await db.shipmentPayment.findMany({ where: { shipmentId: { in: ids } } }) : [];
  const customers = await db.customer.findMany();
  const custById = new Map(customers.map((c) => [c.id, c]));
  const species = await db.fishSpecies.findMany();
  const spById = new Map(species.map((s) => [s.id, s]));

  return ok({
    rows: shipments.map((s) => ({
      ...s,
      agentName: custById.get(s.agentId)?.name ?? '?',
      lines: lines
        .filter((l) => l.shipmentId === s.id)
        .map((l) => ({ ...l, speciesName: spById.get(l.speciesId)?.name ?? '?' })),
      payments: payments.filter((p) => p.shipmentId === s.id),
    })),
  });
});

// POST /api/shipments — dispatch a shipment through the posting engine
export const POST = guard(async (req: NextRequest, { session }) => {
  const body = await req.json().catch(() => null);
  if (!body?.payload) throw new ApiError('payload is required (see daily-entry SHIPMENT).');
  try {
    const res = await submitEntry('SHIPMENT', body.payload, {
      actor: session?.user?.email ?? session?.email ?? 'admin',
      draft: body.draft === true,
    });
    return ok(res, 201);
  } catch (e) {
    throw new ApiError(e instanceof Error ? e.message : 'Dispatch failed.', 400);
  }
});
