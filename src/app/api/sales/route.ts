import { NextRequest } from 'next/server';
import { guard, ok, ApiError } from '@/server/api';
import { db } from '@/lib/db';
import { submitEntry } from '@/server/posting/dispatch';
import { n } from '@/lib/bigmoney';

// GET /api/sales — posted + draft sales with lines, customer names, invoice links
export const GET = guard(async (req: NextRequest) => {
  const u = new URL(req.url);
  const customerId = u.searchParams.get('customerId') ?? '';
  const status = u.searchParams.get('status') ?? 'POSTED';
  const where: Record<string, unknown> = {};
  if (status !== 'ALL') where.status = status;
  else where.status = { in: ['POSTED', 'DRAFT'] };
  if (customerId) where.customerId = customerId;
  const sales = await db.sale.findMany({ where, orderBy: { date: 'desc' } });
  const saleIds = sales.map((s) => s.id);
  const lines = saleIds.length ? await db.saleLine.findMany({ where: { saleId: { in: saleIds } } }) : [];
  const customers = await db.customer.findMany();
  const custById = new Map(customers.map((c) => [c.id, c]));
  const species = await db.fishSpecies.findMany();
  const spById = new Map(species.map((s) => [s.id, s]));
  const invoices = await db.invoice.findMany();
  const invById = new Map(invoices.map((i) => [i.id, i]));
  const transactions = await db.transaction.findMany({ where: { saleId: { in: saleIds } } });
  const txBySale = new Map(transactions.map((t) => [t.saleId, t]));

  return ok({
    rows: sales.map((s) => {
      const tx = txBySale.get(s.id);
      return {
        ...s,
        customerName: custById.get(s.customerId)?.name ?? '?',
        openCents: Math.max(n(s.onCreditCents) - n(s.allocatedCents), 0),
        invoice: s.invoiceId ? invById.get(s.invoiceId) : null,
        txRef: tx?.ref ?? null,
        txStatus: tx?.status ?? null,
        lines: lines
          .filter((l) => l.saleId === s.id)
          .map((l) => ({ ...l, speciesName: spById.get(l.speciesId)?.name ?? '?' })),
      };
    }),
  });
});

// POST /api/sales — create a fish sale through the posting engine
export const POST = guard(async (req: NextRequest, { session }) => {
  const body = await req.json().catch(() => null);
  if (!body?.payload) throw new ApiError('payload is required (see daily-entry FISH_SALE).');
  try {
    const res = await submitEntry('FISH_SALE', body.payload, {
      actor: session?.user?.email ?? session?.email ?? 'admin',
      draft: body.draft === true,
    });
    return ok(res, 201);
  } catch (e) {
    throw new ApiError(e instanceof Error ? e.message : 'Sale failed.', 400);
  }
});
