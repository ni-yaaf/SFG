import { NextRequest } from 'next/server';
import { guard, ok, ApiError } from '@/server/api';
import { db } from '@/lib/db';
import { submitEntry } from '@/server/posting/dispatch';

// POST /api/shipments/[id] — settle a shipment or record an agent payment
// body: { action: 'settle' | 'payment', payload }
export const POST = guard(async (req: NextRequest, { params, session }) => {
  const { id } = await params;
  const shipment = await db.shipment.findUnique({ where: { id } });
  if (!shipment) throw new ApiError('Shipment not found.', 404);
  const body = await req.json().catch(() => null);
  const action = String(body?.action ?? '');
  const actor = session?.user?.email ?? session?.email ?? 'admin';

  if (action === 'settle') {
    if (shipment.status !== 'DISPATCHED') throw new ApiError(`Shipment is already ${shipment.status.toLowerCase()}.`);
    try {
      const res = await submitEntry(
        'SHIPMENT_SETTLEMENT',
        { ...(body?.payload ?? {}), shipmentId: id },
        { actor }
      );
      return ok(res, 201);
    } catch (e) {
      throw new ApiError(e instanceof Error ? e.message : 'Settlement failed.', 400);
    }
  }

  if (action === 'payment') {
    try {
      const res = await submitEntry(
        'CUSTOMER_PAYMENT',
        { ...(body?.payload ?? {}), customerId: shipment.agentId, shipmentId: id },
        { actor }
      );
      return ok(res, 201);
    } catch (e) {
      throw new ApiError(e instanceof Error ? e.message : 'Payment failed.', 400);
    }
  }

  throw new ApiError('action must be settle or payment.');
});
