import { NextRequest } from 'next/server';
import { guard, ok, ApiError } from '@/server/api';
import { db } from '@/lib/db';
import { submitEntry } from '@/server/posting/dispatch';
import { runDepreciation } from '@/server/posting/assets';
import { n } from '@/lib/bigmoney';

// GET /api/assets — register with accumulated depreciation & book values
export const GET = guard(async () => {
  const assets = await db.asset.findMany({ orderBy: { purchaseDate: 'desc' } });
  const depRuns = await db.depRun.findMany();
  const logs = await db.maintenanceLog.findMany({ orderBy: { date: 'desc' } });
  const rows = assets.map((a) => {
    const runs = depRuns.filter((r) => r.assetId === a.id);
    const accum = runs.reduce((s, r) => s + n(r.amountCents), 0);
    const cost = n(a.costCents);
    const residual = n(a.residualCents);
    const monthly = a.usefulLifeMonths > 0 ? Math.round((cost - residual) / a.usefulLifeMonths) : 0;
    const remaining = cost - residual - accum;
    return {
      ...a,
      costCents: cost,
      residualCents: residual,
      accumDepCents: accum,
      bookValueCents: cost - accum,
      monthlyDepCents: monthly,
      fullyDepreciated: remaining <= 0,
      depRuns: runs,
      maintenance: logs.filter((l) => l.assetId === a.id),
    };
  });
  return ok({
    rows,
    totals: {
      cost: rows.reduce((s, a) => s + a.costCents, 0),
      accumDep: rows.reduce((s, a) => s + a.accumDepCents, 0),
      bookValue: rows.reduce((s, a) => s + a.bookValueCents, 0),
    },
  });
});

// POST /api/assets — purchase an asset, log maintenance, or run depreciation
export const POST = guard(async (req: NextRequest, { session }) => {
  const body = await req.json().catch(() => null);
  const actor = session?.user?.email ?? session?.email ?? 'admin';

  if (body?.action === 'depreciate') {
    const period = String(body?.period ?? '');
    if (!/^\d{4}-\d{2}$/.test(period)) throw new ApiError('period must look like 2026-08.');
    try {
      const res = await db.$transaction((tx) => runDepreciation({ tx, isDemo: false, actor }, period), { timeout: 30000 });
      await db.auditLog.create({ data: { actor, action: 'POST', entity: 'Depreciation', entityId: period, summary: `Depreciation ${period}: MVR ${(res.totalCents / 100).toFixed(2)}` } });
      return ok(res, 201);
    } catch (e) {
      throw new ApiError(e instanceof Error ? e.message : 'Depreciation failed.', 400);
    }
  }

  if (body?.action === 'maintenance') {
    try {
      const { postMaintenance } = await import('@/server/posting/assets');
      const res = await db.$transaction((tx) => postMaintenance({ tx, isDemo: false, actor }, body.payload), { timeout: 30000 });
      return ok({ logged: true, transaction: res ?? null }, 201);
    } catch (e) {
      throw new ApiError(e instanceof Error ? e.message : 'Maintenance failed.', 400);
    }
  }

  const type = String(body?.type ?? '');
  if (type !== 'ASSET_PURCHASE') throw new ApiError('type must be ASSET_PURCHASE (or action depreciate/maintenance).');
  try {
    const res = await submitEntry('ASSET_PURCHASE', body?.payload, { actor });
    return ok(res, 201);
  } catch (e) {
    throw new ApiError(e instanceof Error ? e.message : 'Asset purchase failed.', 400);
  }
});
