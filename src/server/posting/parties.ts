import { z } from 'zod';
import { createPostedJournal } from '../accounting/engine';
import {
  allocateSupplierPayment,
  bankRef,
  finalizeTransaction,
  loadAccounts,
  oneByCategory,
  supplierRef,
  type PostCtx,
  PostingError,
} from './core';

// SFG — supplier payments. Reduces the supplier's Accounts Payable subledger
// and FIFO-allocates across their open credit transactions.

export const supplierPaymentSchema = z.object({
  date: z.coerce.date(),
  supplierId: z.string().min(1, 'Select a supplier.'),
  amountCents: z.number().int().positive('Amount must be greater than zero.'),
  bankAccountId: z.string().min(1, 'Select the account paid from.'),
  reference: z.string().default(''),
  notes: z.string().default(''),
});

export async function postSupplierPayment(ctx: PostCtx, p: z.infer<typeof supplierPaymentSchema>, existingTxId?: string) {
  const accounts = await loadAccounts(ctx);
  const supplier = await supplierRef(ctx, p.supplierId);
  const bank = await bankRef(ctx, p.bankAccountId);
  const ap = oneByCategory(accounts, 'AP', 'Accounts payable');

  const je = await createPostedJournal(ctx.tx, {
    date: p.date,
    memo: `Supplier payment — ${supplier.name}`,
    sourceModule: 'DAILY_ENTRY',
    sourceType: 'SUPPLIER_PAYMENT',
    lines: [
      { accountId: ap.id, debit: p.amountCents, partyType: 'SUPPLIER', partyId: p.supplierId, memo: 'Accounts payable' },
      { accountId: bank!.glAccountId, credit: p.amountCents, bankAccountId: bank!.id, memo: 'Paid from ' + bank!.name },
    ],
    isDemo: ctx.isDemo,
  });

  const tr = await finalizeTransaction(ctx, existingTxId, {
    date: p.date,
    type: 'SUPPLIER_PAYMENT',
    amountCents: p.amountCents,
    description: `Supplier payment — ${supplier.name}` + (p.reference ? ` (${p.reference})` : ''),
    method: bank!.name,
    bankAccountId: bank!.id,
    supplierId: p.supplierId,
    requiresDoc: false,
    journalEntryId: je.id,
  });

  const alloc = await allocateSupplierPayment(ctx, {
    paymentTxId: tr.id,
    supplierId: p.supplierId,
    amountCents: p.amountCents,
  });
  return { transactionId: tr.id, ref: tr.ref, allocations: alloc.allocations, unallocatedCents: alloc.unallocatedCents };
}
