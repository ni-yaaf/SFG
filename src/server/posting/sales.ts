import { z } from 'zod';
import { createPostedJournal } from '../accounting/engine';
import { nextRef } from '../refs';
import {
  bankRef,
  consumeStock,
  customerRef,
  finalizeTransaction,
  loadAccounts,
  mustAccount,
  oneByCategory,
  allocateCustomerPayment,
  type PostCtx,
  PostingError,
} from './core';

// SFG — fish sales & customer payments.
// A fish sale posts ONE compound entry:
//   dr Cash/Bank (received now) + dr Accounts Receivable (credit part)
//   cr Revenue (net of discount, by channel)
//   dr Cost of Fish Sold / cr Fish Inventory (per species, weighted-average cost)
// Inventory is consumed per species; negative stock is rejected.

export const saleLineSchema = z.object({
  speciesId: z.string().min(1, 'Select a species.'),
  pieces: z.number().int().min(0).optional().nullable(),
  weightG: z.number().int().positive('Weight must be greater than zero.'),
  unitPriceCents: z.number().int().positive('Unit price must be greater than zero.'),
});

export const fishSaleSchema = z.object({
  date: z.coerce.date(),
  customerId: z.string().min(1, 'Select a customer.'),
  channel: z.enum(['LOCAL', 'WHOLESALE']).default('LOCAL'),
  tripId: z.string().optional().nullable(),
  dueDate: z.coerce.date().optional().nullable(),
  discountCents: z.number().int().min(0).default(0),
  lines: z.array(saleLineSchema).min(1, 'Add at least one species line.'),
  receivedCents: z.number().int().min(0).default(0),
  bankAccountId: z.string().optional().nullable(),
  notes: z.string().default(''),
  divisionId: z.string().optional().nullable(),
  divisionScope: z.string().optional().nullable(),
  createInvoice: z.boolean().default(false),
});

export interface FishSaleResult {
  transactionId: string;
  ref: string;
  journalRef: string;
  saleId: string;
  saleNo: string;
  invoiceNo?: string;
  totalCents: number;
  receivedCents: number;
  onCreditCents: number;
  cogsCents: number;
  grossProfitCents: number;
}

export async function postFishSale(ctx: PostCtx, p: z.infer<typeof fishSaleSchema>, existingTxId?: string): Promise<FishSaleResult> {
  const accounts = await loadAccounts(ctx);
  const customer = await customerRef(ctx, p.customerId);
  if (customer.type === 'AGENT') throw new PostingError('Agents receive shipments, not direct sales. Use Shipments & Agents.');

  // validate & compute lines
  let subtotal = 0;
  const lineRows: { speciesId: string; pieces?: number; weightG: number; unitPriceCents: number; lineTotalCents: number }[] = [];
  const seen = new Set<string>();
  for (const l of p.lines) {
    if (seen.has(l.speciesId)) throw new PostingError('Each species may appear only once per sale. Combine the weights instead.');
    seen.add(l.speciesId);
    const species = await ctx.tx.fishSpecies.findUnique({ where: { id: l.speciesId } });
    if (!species) throw new PostingError('Fish species not found.');
    const lineTotalCents = Math.round((l.unitPriceCents * l.weightG) / 1000);
    if (lineTotalCents <= 0) throw new PostingError(`Line for ${species.name} totals zero. Check weight and price.`);
    subtotal += lineTotalCents;
    lineRows.push({ speciesId: l.speciesId, pieces: l.pieces ?? undefined, weightG: l.weightG, unitPriceCents: l.unitPriceCents, lineTotalCents });
  }
  if (p.discountCents > subtotal) throw new PostingError('Discount cannot exceed the sale value.');
  const total = subtotal - p.discountCents;
  if (p.receivedCents > total) throw new PostingError('Received now cannot exceed the sale total.');
  const onCredit = total - p.receivedCents;
  if (p.receivedCents > 0 && !p.bankAccountId) throw new PostingError('Money received now needs a cash/bank account.');
  const bank = p.receivedCents > 0 ? await bankRef(ctx, p.bankAccountId) : null;

  // create the sale record first so stock moves can link to it
  const saleNo = await nextRef(ctx.tx, 'SALE', p.date);
  const sale = await ctx.tx.sale.create({
    data: {
      saleNo,
      date: p.date,
      customerId: p.customerId,
      channel: p.channel,
      tripId: p.tripId ?? null,
      status: 'POSTED',
      subtotalCents: subtotal,
      discountCents: p.discountCents,
      totalCents: total,
      receivedCents: p.receivedCents,
      onCreditCents: onCredit,
      allocatedCents: 0,
      method: bank ? bank!.name : 'Credit',
      bankAccountId: bank?.id ?? null,
      dueDate: p.dueDate ?? null,
      notes: p.notes,
      divisionId: p.divisionId ?? null,
      isDemo: ctx.isDemo,
    },
  });
  for (const l of lineRows) {
    await ctx.tx.saleLine.create({
      data: {
        saleId: sale.id,
        speciesId: l.speciesId,
        pieces: l.pieces ?? null,
        weightG: l.weightG,
        unitPriceCents: l.unitPriceCents,
        lineTotalCents: l.lineTotalCents,
        isDemo: ctx.isDemo,
      },
    });
  }

  // consume stock per species (validates against negative inventory)
  const consumption: { speciesId: string; name: string; weightG: number; costCents: number }[] = [];
  for (const l of lineRows) {
    const species = (await ctx.tx.fishSpecies.findUnique({ where: { id: l.speciesId } }))!;
    const used = await consumeStock(ctx, {
      date: p.date,
      speciesId: l.speciesId,
      speciesName: species.name,
      weightG: l.weightG,
      refType: 'SALE',
      refId: sale.id,
      memo: 'Sold',
      divisionId: p.divisionId ?? null,
    });
    consumption.push({ speciesId: l.speciesId, name: species.name, weightG: l.weightG, costCents: used.totalCostCents });
  }
  const cogs = consumption.reduce((s, c) => s + c.costCents, 0);

  const revenueCode = p.channel === 'WHOLESALE' ? '4020' : '4000';
  const revenue = mustAccount(accounts, revenueCode, 'Fish sales revenue');
  const ar = oneByCategory(accounts, 'AR', 'Accounts receivable');
  const cogsAcc = mustAccount(accounts, '4500', 'Cost of fish sold');
  const inventory = oneByCategory(accounts, 'INVENTORY', 'Fish inventory');

  // optional invoice
  let invoiceId: string | null = null;
  let invoiceNo: string | undefined;
  if (p.createInvoice) {
    invoiceNo = await nextRef(ctx.tx, 'INV', p.date);
    const inv = await ctx.tx.invoice.create({
      data: {
        invoiceNo,
        saleId: sale.id,
        customerId: p.customerId,
        date: p.date,
        dueDate: p.dueDate ?? null,
        status: p.receivedCents >= total && total > 0 ? 'PAID' : p.receivedCents > 0 ? 'PARTIAL' : 'ISSUED',
        subtotalCents: subtotal,
        discountCents: p.discountCents,
        totalCents: total,
        paidCents: p.receivedCents,
        notes: p.notes,
        isDemo: ctx.isDemo,
        issuedAt: new Date(),
      },
    });
    invoiceId = inv.id;
    await ctx.tx.sale.update({ where: { id: sale.id }, data: { invoiceId } });
  }

  // journal
  const lines: Parameters<typeof createPostedJournal>[1]['lines'] = [];
  if (bank && p.receivedCents > 0) {
    lines.push({ accountId: bank!.glAccountId, debit: p.receivedCents, bankAccountId: bank!.id, memo: 'Received now' });
  }
  if (onCredit > 0) {
    lines.push({ accountId: ar.id, debit: onCredit, partyType: 'CUSTOMER', partyId: p.customerId, saleId: sale.id, invoiceId: invoiceId ?? undefined, memo: customer.name });
  }
  lines.push({ accountId: revenue.id, credit: total, memo: `${p.channel === 'WHOLESALE' ? 'Wholesale' : 'Local'} fish sales` });
  for (const c of consumption) {
    lines.push({ accountId: cogsAcc.id, debit: c.costCents, speciesId: c.speciesId, memo: `COGS — ${c.name}` });
    lines.push({ accountId: inventory.id, credit: c.costCents, speciesId: c.speciesId, memo: `Inventory out — ${c.name}` });
  }
  const je = await createPostedJournal(ctx.tx, {
    date: p.date,
    memo: `Fish sale ${saleNo} — ${customer.name}`,
    divisionId: p.divisionId ?? null,
    divisionScope: p.divisionScope ?? (p.divisionId ? 'DIVISION' : 'HEAD_OFFICE'),
    sourceModule: 'SALES',
    sourceType: 'FISH_SALE',
    sourceId: sale.id,
    lines,
    isDemo: ctx.isDemo,
  });
  await ctx.tx.sale.update({ where: { id: sale.id }, data: { journalEntryId: je.id } });

  const tr = await finalizeTransaction(ctx, existingTxId, {
    date: p.date,
    type: 'FISH_SALE',
    amountCents: total,
    description: `Fish sale ${saleNo} — ${customer.name} (${lineRows.length} species, ${(lineRows.reduce((s, l) => s + l.weightG, 0) / 1000).toFixed(1)} kg)${onCredit > 0 ? `, MVR ${(onCredit / 100).toFixed(2)} on credit` : ''}`,
    method: bank ? bank!.name : 'Credit',
    bankAccountId: bank?.id ?? null,
    divisionId: p.divisionId ?? null,
    divisionScope: p.divisionScope ?? undefined,
    category: revenue.id,
    customerId: p.customerId,
    tripId: p.tripId ?? null,
    saleId: sale.id,
    invoiceId,
    requiresDoc: false,
    journalEntryId: je.id,
  });

  return {
    transactionId: tr.id,
    ref: tr.ref,
    journalRef: je.ref,
    saleId: sale.id,
    saleNo,
    invoiceNo,
    totalCents: total,
    receivedCents: p.receivedCents,
    onCreditCents: onCredit,
    cogsCents: cogs,
    grossProfitCents: total - cogs,
  };
}

// ---------- customer payment ----------
export const customerPaymentSchema = z.object({
  date: z.coerce.date(),
  customerId: z.string().min(1, 'Select a customer.'),
  amountCents: z.number().int().positive('Amount must be greater than zero.'),
  bankAccountId: z.string().min(1, 'Select where the money was received.'),
  reference: z.string().default(''),
  notes: z.string().default(''),
  shipmentId: z.string().optional().nullable(), // agent settlement payment
});

export interface CustomerPaymentResult {
  transactionId: string;
  ref: string;
  allocations: { saleId: string; invoiceNo?: string; amountCents: number }[];
  unallocatedCents: number;
}

export async function postCustomerPayment(
  ctx: PostCtx,
  p: z.infer<typeof customerPaymentSchema>,
  existingTxId?: string
): Promise<CustomerPaymentResult> {
  const accounts = await loadAccounts(ctx);
  const customer = await customerRef(ctx, p.customerId);
  const bank = await bankRef(ctx, p.bankAccountId);
  const ar = oneByCategory(accounts, 'AR', 'Accounts receivable');

  const isAgent = customer.type === 'AGENT';
  let allocResult: { allocations: { saleId: string; amountCents: number }[]; unallocatedCents: number } = {
    allocations: [],
    unallocatedCents: 0,
  };
  let shipmentApplied: { shipmentId: string; shipmentNo: string } | null = null;

  if (isAgent) {
    if (!p.shipmentId) throw new PostingError('For agents, select the shipment this payment settles.');
    const sh = await ctx.tx.shipment.findUnique({ where: { id: p.shipmentId } });
    if (!sh) throw new PostingError('Shipment not found.');
    if (sh.agentId !== p.customerId) throw new PostingError('That shipment belongs to a different agent.');
    if (sh.status !== 'SETTLED') throw new PostingError('Record the settlement first; payments are applied afterwards.');
    if (p.amountCents > sh.outstandingCents) {
      throw new PostingError(`Payment exceeds the outstanding settlement (MVR ${(sh.outstandingCents / 100).toFixed(2)}).`);
    }
  }

  const je = await createPostedJournal(ctx.tx, {
    date: p.date,
    memo: isAgent ? `Agent settlement payment — ${customer.name}` : `Customer payment — ${customer.name}`,
    sourceModule: 'SALES',
    sourceType: 'CUSTOMER_PAYMENT',
    lines: [
      { accountId: bank!.glAccountId, debit: p.amountCents, bankAccountId: bank!.id, memo: 'Received in ' + bank!.name },
      {
        accountId: ar.id,
        credit: p.amountCents,
        partyType: 'CUSTOMER',
        partyId: p.customerId,
        shipmentId: p.shipmentId ?? undefined,
        memo: isAgent ? 'Agent settlement' : 'Accounts receivable',
      },
    ],
    isDemo: ctx.isDemo,
  });

  const tr = await finalizeTransaction(ctx, existingTxId, {
    date: p.date,
    type: 'CUSTOMER_PAYMENT',
    amountCents: p.amountCents,
    description: (isAgent ? 'Agent settlement payment' : 'Customer payment') + ` — ${customer.name}` + (p.reference ? ` (${p.reference})` : ''),
    method: bank!.name,
    bankAccountId: bank!.id,
    customerId: p.customerId,
    shipmentId: p.shipmentId ?? null,
    requiresDoc: false,
    journalEntryId: je.id,
  });

  if (isAgent && p.shipmentId) {
    const sh = (await ctx.tx.shipment.findUnique({ where: { id: p.shipmentId } }))!;
    await ctx.tx.shipmentPayment.create({
      data: {
        shipmentId: sh.id,
        date: p.date,
        amountCents: p.amountCents,
        method: bank!.name,
        bankAccountId: bank!.id,
        reference: p.reference,
        transactionId: tr.id,
        journalEntryId: je.id,
        isDemo: ctx.isDemo,
      },
    });
    await ctx.tx.shipment.update({
      where: { id: sh.id },
      data: { receivedCents: { increment: p.amountCents }, outstandingCents: { decrement: p.amountCents } },
    });
    shipmentApplied = { shipmentId: sh.id, shipmentNo: sh.shipNo };
  } else {
    allocResult = await allocateCustomerPayment(ctx, {
      paymentTxId: tr.id,
      customerId: p.customerId,
      amountCents: p.amountCents,
      date: p.date,
    });
  }

  return {
    transactionId: tr.id,
    ref: tr.ref,
    allocations: allocResult.allocations.map((a) => ({ saleId: a.saleId, amountCents: a.amountCents })),
    unallocatedCents: allocResult.unallocatedCents,
  };
}
