import { z } from 'zod';
import { n } from '@/lib/bigmoney';
import { createPostedJournal } from '../accounting/engine';
import { currencySchema, fxRateSchema, resolveRate, fxToBaseNum } from '../accounting/fx';
import { nextRef } from '../refs';
import {
  bankLineFx,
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
import { reversePendingArApRevaluation } from '../accounting/fxops';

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
  currency: currencySchema,
  fxRateBp: fxRateSchema,
  discountCents: z.number().int().min(0).default(0), // in `currency`
  lines: z.array(saleLineSchema).min(1, 'Add at least one species line.'), // unitPriceCents in `currency`
  receivedCents: z.number().int().min(0).default(0), // in `currency`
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

  const fx = await resolveRate(ctx.tx, p.date, p.currency, p.fxRateBp);
  const currency = fx.currency;
  const isUsd = fx.currency === 'USD';
  const rateBp = isUsd ? fx.rateBp : 0;
  const cvt = (x: number) => (isUsd ? fxToBaseNum(x, rateBp) : x);

  // validate & compute lines — totals in the ENTRY currency, then converted to MVR book
  let subtotalFc = 0;
  let subtotal = 0;
  const lineRows: { speciesId: string; pieces?: number; weightG: number; unitPriceCents: number; fcUnitPriceCents?: number; lineTotalCents: number }[] = [];
  const seen = new Set<string>();
  for (const l of p.lines) {
    if (seen.has(l.speciesId)) throw new PostingError('Each species may appear only once per sale. Combine the weights instead.');
    seen.add(l.speciesId);
    const species = await ctx.tx.fishSpecies.findUnique({ where: { id: l.speciesId } });
    if (!species) throw new PostingError('Fish species not found.');
    const lineTotalFc = Math.round((l.unitPriceCents * l.weightG) / 1000);
    if (lineTotalFc <= 0) throw new PostingError(`Line for ${species.name} totals zero. Check weight and price.`);
    subtotalFc += lineTotalFc;
    subtotal += cvt(lineTotalFc);
    lineRows.push({
      speciesId: l.speciesId,
      pieces: l.pieces ?? undefined,
      weightG: l.weightG,
      unitPriceCents: cvt(l.unitPriceCents), // MVR book per kg
      fcUnitPriceCents: currency === 'USD' ? l.unitPriceCents : undefined,
      lineTotalCents: cvt(lineTotalFc),
    });
  }
  if (p.discountCents > subtotalFc) throw new PostingError('Discount cannot exceed the sale value.');
  const discount = cvt(p.discountCents);
  const total = subtotal - discount; // MVR book
  const totalFc = subtotalFc - p.discountCents;
  if (p.receivedCents > totalFc) throw new PostingError('Received now cannot exceed the sale total.');
  const received = cvt(p.receivedCents);
  const onCredit = total - received;
  const onCreditFc = totalFc - p.receivedCents;
  if (p.receivedCents > 0 && !p.bankAccountId) throw new PostingError('Money received now needs a cash/bank account.');
  const bank = p.receivedCents > 0 ? await bankRef(ctx, p.bankAccountId) : null;
  // currency compatibility first — before the sale record, lines and stock are created
  const bankFx = bank && p.receivedCents > 0 ? bankLineFx(bank, { currency, fcCents: isUsd ? p.receivedCents : null, rateBp: isUsd ? rateBp : null }) : {};
  const fcMeta = isUsd ? { currency: 'USD' as const, fxRateBp: rateBp } : {};
  const fc = (x: number) => (isUsd ? { fcCents: x } : {});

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
      discountCents: discount,
      totalCents: total,
      receivedCents: received,
      onCreditCents: onCredit,
      allocatedCents: 0,
      currency,
      fxRateBp: isUsd ? rateBp : null,
      fcTotalCents: isUsd ? totalFc : null,
      fcOnCreditCents: isUsd ? onCreditFc : null,
      fcAllocatedCents: 0,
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
        fcUnitPriceCents: l.fcUnitPriceCents ?? null,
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
        status: received >= total && total > 0 ? 'PAID' : received > 0 ? 'PARTIAL' : 'ISSUED',
        subtotalCents: subtotal,
        discountCents: discount,
        totalCents: total,
        paidCents: received,
        currency,
        fcTotalCents: isUsd ? totalFc : null,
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
  if (bank && received > 0) {
    // the received-now bank line records what the ACCOUNT holds (fc only on a USD account);
    // a USD sale paid into an MVR account is a conversion before deposit — booked in MVR
    lines.push({ accountId: bank!.glAccountId, debit: received, bankAccountId: bank!.id, memo: 'Received now', ...bankFx });
  }
  if (onCredit > 0) {
    lines.push({ accountId: ar.id, debit: onCredit, partyType: 'CUSTOMER', partyId: p.customerId, saleId: sale.id, invoiceId: invoiceId ?? undefined, memo: customer.name, ...fcMeta, ...fc(onCreditFc) });
  }
  lines.push({ accountId: revenue.id, credit: total, memo: `${p.channel === 'WHOLESALE' ? 'Wholesale' : 'Local'} fish sales`, ...fcMeta, ...fc(totalFc) });
  for (const c of consumption) {
    lines.push({ accountId: cogsAcc.id, debit: c.costCents, speciesId: c.speciesId, memo: `COGS — ${c.name}` });
    lines.push({ accountId: inventory.id, credit: c.costCents, speciesId: c.speciesId, memo: `Inventory out — ${c.name}` });
  }
  const je = await createPostedJournal(ctx.tx, {
    date: p.date,
    memo: `Fish sale ${saleNo} — ${customer.name}` + (isUsd ? ` (USD ${(totalFc / 100).toFixed(2)} @ ${(rateBp / 10000).toFixed(4)})` : ''),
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
    currency,
    fcAmountCents: isUsd ? totalFc : null,
    fxRateBp: isUsd ? rateBp : null,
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
    receivedCents: received,
    onCreditCents: onCredit,
    cogsCents: cogs,
    grossProfitCents: total - cogs,
  };
}

// ---------- customer payment ----------
// Supports MVR and USD receipts. A USD payment settling USD-denominated
// receivables releases AR at the original booking rate and posts the realized
// FX difference to 4210 Realized FX Gain/(Loss).
export const customerPaymentSchema = z.object({
  date: z.coerce.date(),
  customerId: z.string().min(1, 'Select a customer.'),
  amountCents: z.number().int().positive('Amount must be greater than zero.'), // in `currency`
  currency: currencySchema,
  fxRateBp: fxRateSchema,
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
  fxDeltaCents: number;
  journalRef: string;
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
  const fx = await resolveRate(ctx.tx, p.date, p.currency, p.fxRateBp);
  const currency = fx.currency;
  const isUsd = fx.currency === 'USD';
  const rateBp = isUsd ? fx.rateBp : 0;
  const fcPaidCents = isUsd ? p.amountCents : null;
  const baseAmount = isUsd ? fxToBaseNum(p.amountCents, rateBp) : p.amountCents;
  const fcMeta = isUsd ? { currency: 'USD' as const, fcCents: p.amountCents, fxRateBp: rateBp } : {};

  const isAgent = customer.type === 'AGENT';
  // currency compatibility first — before ANY state is created, so a rejected
  // entry (e.g. an MVR amount into a USD account) leaves nothing behind
  const bankFx = bankLineFx(bank!, { currency, fcCents: isUsd ? p.amountCents : null, rateBp: isUsd ? rateBp : null });
  let allocResult: { allocations: { saleId: string; amountCents: number }[]; unallocatedCents: number; fxDeltaCents: number } = {
    allocations: [],
    unallocatedCents: 0,
    fxDeltaCents: 0,
  };
  let agentFx = 0;
  if (isAgent) {
    if (!p.shipmentId) throw new PostingError('For agents, select the shipment this payment settles.');
    const sh = await ctx.tx.shipment.findUnique({ where: { id: p.shipmentId } });
    if (!sh) throw new PostingError('Shipment not found.');
    if (sh.agentId !== p.customerId) throw new PostingError('That shipment belongs to a different agent.');
    if (sh.status !== 'SETTLED') throw new PostingError('Record the settlement first; payments are applied afterwards.');
    const outstanding = n(sh.outstandingCents);
    if (isUsd) {
      if (sh.currency !== 'USD' || sh.fxRateBp == null) {
        throw new PostingError('This shipment was settled in MVR — receive the payment in MVR.');
      }
      const fcOutstanding = n(sh.fcNetCents) - n(sh.fcReceivedCents);
      if (p.amountCents > fcOutstanding) {
        throw new PostingError(`Payment exceeds the outstanding USD amount (USD ${(fcOutstanding / 100).toFixed(2)}).`);
      }
    } else if (baseAmount > outstanding) {
      throw new PostingError(`Payment exceeds the outstanding settlement (MVR ${(outstanding / 100).toFixed(2)}).`);
    }
  }

  // settling USD receivables restores the raw booking-rate basis: withdraw
  // any pending AR revaluation first so realized FX is never double counted
  await reversePendingArApRevaluation(ctx.tx, p.date, 'AR');

  // create the Transaction first so allocations can link to it; the journal
  // entry is attached immediately after (same db transaction — atomic).
  const tr = await finalizeTransaction(ctx, existingTxId, {
    date: p.date,
    type: 'CUSTOMER_PAYMENT',
    amountCents: baseAmount,
    currency,
    fcAmountCents: fcPaidCents,
    fxRateBp: isUsd ? rateBp : null,
    description: (isAgent ? 'Agent settlement payment' : 'Customer payment') + ` — ${customer.name}` + (p.reference ? ` (${p.reference})` : '') + (isUsd ? ` (USD ${(p.amountCents / 100).toFixed(2)} @ ${(rateBp / 10000).toFixed(4)})` : ''),
    method: bank!.name,
    bankAccountId: bank!.id,
    customerId: p.customerId,
    shipmentId: p.shipmentId ?? null,
    requiresDoc: false,
    journalEntryId: null,
  });

  // AR credit: book value released (+ advance) — computed from the allocation
  let arCredit = baseAmount;
  if (isAgent && p.shipmentId) {
    const sh = (await ctx.tx.shipment.findUnique({ where: { id: p.shipmentId } }))!;
    let release: number;
    let agentFcIncrement = 0; // USD outstanding reduced by this payment
    if (currency === 'USD') {
      const settleRate = sh.fxRateBp!;
      const cashPart = fxToBaseNum(p.amountCents, fx.rateBp);
      const bookRelease = fxToBaseNum(p.amountCents, settleRate);
      agentFx = cashPart - bookRelease;
      release = bookRelease;
      agentFcIncrement = p.amountCents;
    } else {
      release = baseAmount;
      if (sh.currency === 'USD' && sh.fxRateBp) {
        // an MVR payment settles USD-denominated agent AR by conversion: reduce
        // the USD outstanding by the MVR amount at the shipment's settlement rate
        const fcOpen = n(sh.fcNetCents) - n(sh.fcReceivedCents);
        agentFcIncrement = Math.min(Math.round((baseAmount * 10000) / sh.fxRateBp), Math.max(fcOpen, 0));
      }
    }
    arCredit = release;
    await ctx.tx.shipmentPayment.create({
      data: {
        shipmentId: sh.id,
        date: p.date,
        amountCents: arCredit,
        method: bank!.name,
        bankAccountId: bank!.id,
        reference: p.reference,
        transactionId: tr.id,
        isDemo: ctx.isDemo,
      },
    });
    await ctx.tx.shipment.update({
      where: { id: sh.id },
      data: {
        receivedCents: { increment: arCredit },
        outstandingCents: { decrement: arCredit },
        ...(agentFcIncrement > 0 ? { fcReceivedCents: { increment: agentFcIncrement } } : {}),
      },
    });
  } else {
    allocResult = await allocateCustomerPayment(ctx, {
      paymentTxId: tr.id,
      customerId: p.customerId,
      amountCents: baseAmount,
      date: p.date,
      fcPaidCents,
      fxRateBp: isUsd ? rateBp : null,
    });
    arCredit = baseAmount - allocResult.fxDeltaCents;
  }

  const fxDelta = isAgent ? agentFx : allocResult.fxDeltaCents;
  const lines: Parameters<typeof createPostedJournal>[1]['lines'] = [
    { accountId: bank!.glAccountId, debit: baseAmount, bankAccountId: bank!.id, memo: 'Received in ' + bank!.name, ...bankFx },
    {
      accountId: ar.id,
      credit: arCredit,
      partyType: 'CUSTOMER',
      partyId: p.customerId,
      shipmentId: p.shipmentId ?? undefined,
      memo: isAgent ? 'Agent settlement' : 'Accounts receivable',
    },
  ];
  if (fxDelta > 0) {
    const fxAcc = mustAccount(accounts, '4210', 'Realized FX gain/(loss)');
    lines.push({ accountId: fxAcc.id, credit: fxDelta, memo: 'Realized FX gain — USD settled above booking rate' });
  } else if (fxDelta < 0) {
    const fxAcc = mustAccount(accounts, '4210', 'Realized FX gain/(loss)');
    lines.push({ accountId: fxAcc.id, debit: -fxDelta, memo: 'Realized FX loss — USD settled below booking rate' });
  }
  const je = await createPostedJournal(ctx.tx, {
    date: p.date,
    memo: isAgent ? `Agent settlement payment — ${customer.name}` : `Customer payment — ${customer.name}`,
    sourceModule: 'SALES',
    sourceType: 'CUSTOMER_PAYMENT',
    lines,
    isDemo: ctx.isDemo,
  });
  await ctx.tx.transaction.update({ where: { id: tr.id }, data: { journalEntryId: je.id } });
  if (isAgent && p.shipmentId) {
    await ctx.tx.shipmentPayment.updateMany({ where: { transactionId: tr.id }, data: { journalEntryId: je.id } });
  }

  return {
    transactionId: tr.id,
    ref: tr.ref,
    allocations: allocResult.allocations.map((a) => ({ saleId: a.saleId, amountCents: a.amountCents })),
    unallocatedCents: allocResult.unallocatedCents,
    fxDeltaCents: fxDelta,
    journalRef: je.ref,
  };
}
