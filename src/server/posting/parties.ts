import { z } from 'zod';
import { createPostedJournal, type LineSpec } from '../accounting/engine';
import { currencySchema, fxRateSchema, resolveRate, fxToBaseNum } from '../accounting/fx';
import {
  allocateSupplierPayment,
  bankLineFx,
  bankRef,
  finalizeTransaction,
  loadAccounts,
  oneByCategory,
  supplierRef,
  mustAccount,
  type PostCtx,
} from './core';
import { reversePendingArApRevaluation } from '../accounting/fxops';

// SFG — supplier payments. Reduces the supplier's Accounts Payable subledger
// and FIFO-allocates across their open credit transactions.
// USD payments settle USD-denominated payables by their USD amount: the AP is
// released at the booking rate and the difference to today's rate is posted
// to 4210 Realized FX Gain/(Loss).

export const supplierPaymentSchema = z.object({
  date: z.coerce.date(),
  supplierId: z.string().min(1, 'Select a supplier.'),
  amountCents: z.number().int().positive('Amount must be greater than zero.'), // in `currency`
  currency: currencySchema,
  fxRateBp: fxRateSchema,
  bankAccountId: z.string().min(1, 'Select the account paid from.'),
  reference: z.string().default(''),
  notes: z.string().default(''),
});

export async function postSupplierPayment(ctx: PostCtx, p: z.infer<typeof supplierPaymentSchema>, existingTxId?: string) {
  const accounts = await loadAccounts(ctx);
  const supplier = await supplierRef(ctx, p.supplierId);
  const bank = await bankRef(ctx, p.bankAccountId);
  const ap = oneByCategory(accounts, 'AP', 'Accounts payable');
  const fx = await resolveRate(ctx.tx, p.date, p.currency, p.fxRateBp);
  const currency = fx.currency;
  const isUsd = fx.currency === 'USD';
  const rateBp = isUsd ? fx.rateBp : 0;
  const fcPaidCents = currency === 'USD' ? p.amountCents : null;
  const baseAmount = currency === 'USD' ? fxToBaseNum(p.amountCents, fx.rateBp) : p.amountCents;
  const fcMeta = currency === 'USD' ? { currency, fcCents: p.amountCents, fxRateBp: fx.rateBp } : {};

  // currency compatibility first — before ANY state is created (revaluation
  // reversal, allocation, transaction row), so a rejected entry leaves nothing
  const bankFx = bankLineFx(bank!, { currency, fcCents: isUsd ? p.amountCents : null, rateBp: isUsd ? rateBp : null });

  // paying USD payables restores the raw booking-rate basis: withdraw any
  // pending AP revaluation first so realized FX is never double counted
  await reversePendingArApRevaluation(ctx.tx, p.date, 'AP');

  // allocate FIRST so the released book value and FX delta are known before the JE
  const tr = await finalizeTransaction(ctx, existingTxId, {
    date: p.date,
    type: 'SUPPLIER_PAYMENT',
    amountCents: baseAmount,
    currency,
    fcAmountCents: fcPaidCents,
    fxRateBp: currency === 'USD' ? fx.rateBp : null,
    description: `Supplier payment — ${supplier.name}` + (p.reference ? ` (${p.reference})` : '') + (currency === 'USD' ? ` (USD ${(p.amountCents / 100).toFixed(2)} @ ${(fx.rateBp / 10000).toFixed(4)})` : ''),
    method: bank!.name,
    bankAccountId: bank!.id,
    supplierId: p.supplierId,
    requiresDoc: false,
    journalEntryId: null,
  });
  const alloc = await allocateSupplierPayment(ctx, {
    paymentTxId: tr.id,
    supplierId: p.supplierId,
    amountCents: baseAmount,
    fcPaidCents,
    fxRateBp: currency === 'USD' ? fx.rateBp : null,
  });

  // AP debit = book value released (+ any unallocated advance as supplier credit).
  // gain-signed delta: positive = we paid less than book (gain), negative = loss.
  const apDebit = baseAmount + alloc.fxDeltaCents;
  // NB: the AP release line carries no fc/rate metadata — it releases book
  // value (possibly across credit transactions booked at different rates).
  // The cash line records what the ACCOUNT holds — fc only on a USD account.
  const lines: LineSpec[] = [
    { accountId: ap.id, debit: apDebit, partyType: 'SUPPLIER', partyId: p.supplierId, memo: 'Accounts payable' },
    { accountId: bank!.glAccountId, credit: baseAmount, bankAccountId: bank!.id, memo: 'Paid from ' + bank!.name, ...bankFx },
  ];
  if (alloc.fxDeltaCents > 0) {
    const fxAcc = mustAccount(accounts, '4210', 'Realized FX gain/(loss)');
    lines.push({ accountId: fxAcc.id, credit: alloc.fxDeltaCents, memo: `Realized FX gain — USD settled above booking rate` });
  } else if (alloc.fxDeltaCents < 0) {
    const fxAcc = mustAccount(accounts, '4210', 'Realized FX gain/(loss)');
    lines.push({ accountId: fxAcc.id, debit: -alloc.fxDeltaCents, memo: `Realized FX loss — USD settled below booking rate` });
  }
  const je = await createPostedJournal(ctx.tx, {
    date: p.date,
    memo: `Supplier payment — ${supplier.name}`,
    sourceModule: 'DAILY_ENTRY',
    sourceType: 'SUPPLIER_PAYMENT',
    lines,
    isDemo: ctx.isDemo,
  });
  await ctx.tx.transaction.update({ where: { id: tr.id }, data: { journalEntryId: je.id } });

  return { transactionId: tr.id, ref: tr.ref, allocations: alloc.allocations, unallocatedCents: alloc.unallocatedCents, fxDeltaCents: alloc.fxDeltaCents, journalRef: je.ref };
}
