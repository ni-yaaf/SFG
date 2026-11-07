import { NextRequest } from 'next/server';
import { guard, ok, ApiError } from '@/server/api';
import { db } from '@/lib/db';
import { n } from '@/lib/bigmoney';

// GET /api/invoices — with customer names and open amounts
export const GET = guard(async () => {
  const invoices = await db.invoice.findMany({ orderBy: { date: 'desc' } });
  const customers = await db.customer.findMany();
  const custById = new Map(customers.map((c) => [c.id, c]));
  const sales = await db.sale.findMany();
  const saleById = new Map(sales.map((s) => [s.id, s]));
  const saleIds = sales.map((s) => s.id);
  const allLines = saleIds.length ? await db.saleLine.findMany({ where: { saleId: { in: saleIds } } }) : [];
  const species = await db.fishSpecies.findMany();
  const spById = new Map(species.map((s) => [s.id, s]));
  const rows = invoices.map((i) => {
    const sale = i.saleId ? saleById.get(i.saleId) : null;
    const saleLines = sale ? allLines.filter((l) => l.saleId === sale.id) : [];
    return {
      ...i,
      customerName: custById.get(i.customerId)?.name ?? '?',
      openCents: Math.max(n(i.totalCents) - n(i.paidCents), 0),
      saleNo: sale?.saleNo ?? null,
      lines: saleLines.map((l) => ({ ...l, speciesName: spById.get(l.speciesId)?.name ?? '?' })),
    };
  });
  return ok({
    rows,
    totals: {
      issued: rows.filter((r) => r.status !== 'VOID' && r.status !== 'DRAFT').length,
      unpaid: rows.filter((r) => r.status === 'ISSUED' || r.status === 'PARTIAL').length,
      openCents: rows.filter((r) => r.status !== 'VOID').reduce((s, r) => s + Math.max(n(r.totalCents) - n(r.paidCents), 0), 0),
    },
  });
});

// POST /api/invoices — create an invoice for an existing posted sale
export const POST = guard(async (req: NextRequest, { session }) => {
  const body = await req.json().catch(() => null);
  const saleId = String(body?.saleId ?? '');
  const sale = await db.sale.findUnique({ where: { id: saleId } });
  if (!sale) throw new ApiError('Sale not found.', 404);
  if (sale.status !== 'POSTED') throw new ApiError('Only posted sales can be invoiced.');
  if (sale.invoiceId) throw new ApiError('This sale already has an invoice.');
  const actor = session?.user?.email ?? session?.email ?? 'admin';
  const invoice = await db.$transaction(async (tx) => {
    const { nextRef } = await import('@/server/refs');
    const invoiceNo = await nextRef(tx, 'INV', sale.date);
    const inv = await tx.invoice.create({
      data: {
        invoiceNo,
        saleId: sale.id,
        customerId: sale.customerId,
        date: sale.date,
        dueDate: body?.dueDate ? new Date(body.dueDate) : sale.dueDate,
        status: n(sale.onCreditCents) === 0 ? 'PAID' : n(sale.receivedCents) > 0 ? 'PARTIAL' : 'ISSUED',
        subtotalCents: sale.subtotalCents,
        discountCents: sale.discountCents,
        totalCents: sale.totalCents,
        paidCents: sale.receivedCents + sale.allocatedCents,
        notes: String(body?.notes ?? sale.notes ?? ''),
        paymentTerms: String(body?.paymentTerms ?? 'Payment due within 30 days. Cash or bank transfer.'),
        issuedAt: new Date(),
      },
    });
    await tx.sale.update({ where: { id: sale.id }, data: { invoiceId: inv.id } });
    await tx.auditLog.create({ data: { actor, action: 'CREATE', entity: 'Invoice', entityId: inv.id, summary: `Invoice ${invoiceNo} for sale ${sale.saleNo}` } });
    return inv;
  });
  return ok(invoice, 201);
});
