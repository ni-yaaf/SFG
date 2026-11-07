import { NextRequest } from 'next/server';
import { guard, ok, ApiError } from '@/server/api';
import { db } from '@/lib/db';
import { submitEntry } from '@/server/posting/dispatch';
import { getInventoryValuation } from '@/server/reports/ledger';
import { n } from '@/lib/bigmoney';

// GET /api/inventory — species, live valuation, recent movements
export const GET = guard(async () => {
  const valuation = await getInventoryValuation();
  const moves = await db.inventoryMove.findMany({ orderBy: { date: 'desc' }, take: 120 });
  const species = await db.fishSpecies.findMany({ orderBy: { name: 'asc' } });
  const spById = new Map(species.map((s) => [s.id, s]));
  const valBySpecies = new Map(valuation.map((v) => [v.speciesId, v]));
  const sales = await db.sale.findMany({ where: { status: 'POSTED' } });
  const saleById = new Map(sales.map((s) => [s.id, s]));

  const inbound = new Map<string, { kg: number; cost: number }>();
  const sold = new Map<string, { kg: number; cost: number; revenue: number }>();
  const spoiled = new Map<string, number>();
  for (const m of moves) {
    if (m.direction === 'IN') {
      const cur = inbound.get(m.speciesId) ?? { kg: 0, cost: 0 };
      cur.kg += m.weightG;
      cur.cost += n(m.totalCostCents);
      inbound.set(m.speciesId, cur);
    }
    if (m.direction === 'OUT' && m.refType === 'SALE') {
      const cur = sold.get(m.speciesId) ?? { kg: 0, cost: 0, revenue: 0 };
      cur.kg += m.weightG;
      cur.cost += n(m.totalCostCents);
      sold.set(m.speciesId, cur);
    }
    if (m.direction === 'SPOIL') {
      spoiled.set(m.speciesId, (spoiled.get(m.speciesId) ?? 0) + m.weightG);
    }
  }
  // revenue by species from sale lines
  const saleLines = await db.saleLine.findMany();
  for (const sl of saleLines) {
    const s = saleById.get(sl.saleId);
    if (!s) continue;
    const cur = sold.get(sl.speciesId) ?? { kg: 0, cost: 0, revenue: 0 };
    cur.revenue += n(sl.lineTotalCents);
    sold.set(sl.speciesId, cur);
  }

  return ok({
    valuation,
    species: species.map((s) => {
      const v = valBySpecies.get(s.id);
      const inb = inbound.get(s.id) ?? { kg: 0, cost: 0 };
      const sl = sold.get(s.id) ?? { kg: 0, cost: 0, revenue: 0 };
      return {
        ...s,
        onHandKg: v?.weightG ?? 0,
        valueCents: v?.valueCents ?? 0,
        avgCostCents: v?.avgCentsPerKg ?? 0,
        inboundKg: inb.kg,
        inboundCostCents: inb.cost,
        soldKg: sl.kg,
        soldCostCents: sl.cost,
        soldRevenueCents: sl.revenue,
        grossMarginCents: sl.revenue - sl.cost,
        spoiledKg: spoiled.get(s.id) ?? 0,
      };
    }),
    moves: moves.map((m) => ({ ...m, speciesName: spById.get(m.speciesId)?.name ?? '?' })),
  });
});

// POST /api/inventory — purchase / spoilage / adjustment through the posting engine
export const POST = guard(async (req: NextRequest, { session }) => {
  const body = await req.json().catch(() => null);
  const type = String(body?.type ?? '');
  if (!['FISH_PURCHASE', 'INVENTORY_SPOILAGE', 'INVENTORY_ADJUSTMENT'].includes(type)) {
    throw new ApiError('type must be FISH_PURCHASE, INVENTORY_SPOILAGE or INVENTORY_ADJUSTMENT.');
  }
  try {
    const res = await submitEntry(type, body?.payload, {
      actor: session?.user?.email ?? session?.email ?? 'admin',
      draft: body?.draft === true,
    });
    return ok(res, 201);
  } catch (e) {
    throw new ApiError(e instanceof Error ? e.message : 'Operation failed.', 400);
  }
});
