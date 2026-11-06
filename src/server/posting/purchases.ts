import { z } from 'zod';
import { createPostedJournal } from '../accounting/engine';
import { nextRef } from '../refs';
import {
  addStock,
  bankRef,
  finalizeTransaction,
  loadAccounts,
  mustAccount,
  oneByCategory,
  supplierRef,
  type PostCtx,
  PostingError,
} from './core';

// SFG — fish purchases from suppliers. Stock enters at the purchase cost
// (feeds the weighted average). Supports part-cash / part-credit.

export const purchaseLineSchema = z.object({
  speciesId: z.string().min(1, 'Select a species.'),
  pieces: z.number().int().min(0).optional().nullable(),
  weightG: z.number().int().positive('Weight must be greater than zero.'),
  unitCostCents: z.number().int().min(0, 'Unit cost cannot be negative.'),
});

export const fishPurchaseSchema = z.object({
  date: z.coerce.date(),
  supplierId: z.string().min(1, 'Select a supplier.'),
  lines: z.array(purchaseLineSchema).min(1, 'Add at least one species line.'),
  paidNowCents: z.number().int().min(0).default(0),
  bankAccountId: z.string().optional().nullable(),
  notes: z.string().default(''),
  externalRef: z.string().optional().nullable(),
  divisionId: z.string().optional().nullable(),
  divisionScope: z.string().optional().nullable(),
});

export async function postFishPurchase(ctx: PostCtx, p: z.infer<typeof fishPurchaseSchema>, existingTxId?: string) {
  const accounts = await loadAccounts(ctx);
  const supplier = await supplierRef(ctx, p.supplierId);
  const inventory = oneByCategory(accounts, 'INVENTORY', 'Fish inventory');
  const ap = oneByCategory(accounts, 'AP', 'Accounts payable');

  let total = 0;
  const lineRows: { speciesId: string; pieces?: number; weightG: number; unitCostCents: number; costCents: number }[] = [];
  const seen = new Set<string>();
  for (const l of p.lines) {
    if (seen.has(l.speciesId)) throw new PostingError('Each species may appear only once per purchase.');
    seen.add(l.speciesId);
    const species = await ctx.tx.fishSpecies.findUnique({ where: { id: l.speciesId } });
    if (!species) throw new PostingError('Fish species not found.');
    const costCents = Math.round((l.unitCostCents * l.weightG) / 1000);
    total += costCents;
    lineRows.push({ speciesId: l.speciesId, pieces: l.pieces ?? undefined, weightG: l.weightG, unitCostCents: l.unitCostCents, costCents });
  }
  if (total <= 0) throw new PostingError('Purchase total must be greater than zero.');
  if (p.paidNowCents > total) throw new PostingError('Paid now cannot exceed the purchase total.');
  const onCredit = total - p.paidNowCents;
  if (p.paidNowCents > 0 && !p.bankAccountId) throw new PostingError('Cash paid now needs a cash/bank account.');
  const bank = p.paidNowCents > 0 ? await bankRef(ctx, p.bankAccountId) : null;

  // stock in (linked to the transaction for reversal support)
  const moveIds: string[] = [];
  for (const l of lineRows) {
    const added = await addStock(ctx, {
      date: p.date,
      speciesId: l.speciesId,
      weightG: l.weightG,
      unitCostCents: l.unitCostCents,
      refType: 'PURCHASE',
      memo: `Purchased from ${supplier.name}`,
      divisionId: p.divisionId ?? null,
    });
    moveIds.push(added.moveId);
  }

  const lines: Parameters<typeof createPostedJournal>[1]['lines'] = [
    { accountId: inventory.id, debit: total, memo: `Fish purchased from ${supplier.name}` },
  ];
  if (bank && p.paidNowCents > 0) {
    lines.push({ accountId: bank!.glAccountId, credit: p.paidNowCents, bankAccountId: bank!.id, memo: 'Paid from ' + bank!.name });
  }
  if (onCredit > 0) {
    lines.push({ accountId: ap.id, credit: onCredit, partyType: 'SUPPLIER', partyId: p.supplierId, memo: 'On credit' });
  }
  const je = await createPostedJournal(ctx.tx, {
    date: p.date,
    memo: `Fish purchase from ${supplier.name}`,
    divisionId: p.divisionId ?? null,
    divisionScope: p.divisionScope ?? (p.divisionId ? 'DIVISION' : 'HEAD_OFFICE'),
    sourceModule: 'INVENTORY',
    sourceType: 'FISH_PURCHASE',
    lines,
    isDemo: ctx.isDemo,
  });

  const method = bank ? bank!.name + (onCredit > 0 ? ' + credit' : '') : 'Credit';
  const tr = await finalizeTransaction(ctx, existingTxId, {
    date: p.date,
    type: 'FISH_PURCHASE',
    amountCents: total,
    description: `Fish purchase from ${supplier.name} (${lineRows.length} species, ${(lineRows.reduce((s, l) => s + l.weightG, 0) / 1000).toFixed(1)} kg)`,
    method,
    bankAccountId: bank?.id ?? null,
    divisionId: p.divisionId ?? null,
    divisionScope: p.divisionScope ?? undefined,
    category: inventory.id,
    supplierId: p.supplierId,
    externalRef: p.externalRef ?? null,
    requiresDoc: true,
    journalEntryId: je.id,
  });
  if (moveIds.length) {
    await ctx.tx.inventoryMove.updateMany({ where: { id: { in: moveIds } }, data: { refId: tr.id } });
  }
  return tr;
}
