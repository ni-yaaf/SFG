import { NextRequest } from 'next/server';
import { guard, ok, ApiError } from '@/server/api';
import { db } from '@/lib/db';
import { submitEntry } from '@/server/posting/dispatch';
import { n } from '@/lib/bigmoney';

// GET /api/fishery — trips with catches, costs, per-trip metrics
export const GET = guard(async () => {
  const trips = await db.fishingTrip.findMany({ orderBy: { startDate: 'desc' } });
  const catches = await db.tripCatch.findMany();
  const species = await db.fishSpecies.findMany();
  const spById = new Map(species.map((s) => [s.id, s]));
  const sales = await db.sale.findMany({ where: { status: 'POSTED' } });

  const saleCogsMoves = await db.inventoryMove.findMany({ where: { refType: 'SALE' } });

  const rows = trips.map((t) => {
    const tripCatches = catches.filter((c) => c.tripId === t.id);
    // profitability of sales linked to this trip (revenue − actual COGS of those sales)
    const linked = sales.filter((x) => x.tripId === t.id);
    const linkedIds = new Set(linked.map((s) => s.id));
    const linkedRevenue = linked.reduce((s, x) => s + n(x.totalCents), 0);
    const linkedCogs = saleCogsMoves.filter((m) => m.refId && linkedIds.has(m.refId)).reduce((s, m) => s + n(m.totalCostCents), 0);
    return {
      ...t,
      totalCostCents: n(t.fuelCents) + n(t.otherCents),
      catchRows: tripCatches.map((c) => ({ ...c, speciesName: spById.get(c.speciesId)?.name ?? '?', unitCostCents: c.weightG ? Math.round(n(c.allocatedCostCents) / (c.weightG / 1000)) : 0 })),
      linkedSales: linked.map((s) => ({ saleNo: s.saleNo, total: s.totalCents, customer: s.customerId })),
      linkedRevenueCents: linkedRevenue,
      linkedCogsCents: linkedCogs,
      linkedGrossProfitCents: linkedRevenue - linkedCogs,
    };
  });
  return ok({ rows });
});

// POST /api/fishery — record a fishing trip through the posting engine
export const POST = guard(async (req: NextRequest, { session }) => {
  const body = await req.json().catch(() => null);
  if (!body?.payload) throw new ApiError('payload is required (see daily-entry FISHING_TRIP).');
  try {
    const res = await submitEntry('FISHING_TRIP', body.payload, {
      actor: session?.user?.email ?? session?.email ?? 'admin',
      draft: body.draft === true,
    });
    return ok(res, 201);
  } catch (e) {
    throw new ApiError(e instanceof Error ? e.message : 'Trip failed.', 400);
  }
});
