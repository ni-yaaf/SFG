import { z } from 'zod';
import { createPostedJournal } from '../accounting/engine';
import {
  finalizeTransaction,
  loadAccounts,
  mustAccount,
  oneByCategory,
  requireStock,
  stockState,
  type PostCtx,
  PostingError,
} from './core';

// SFG — inventory spoilage & stock corrections.
// Spoilage: stock out at weighted-average cost -> Other Operating Expenses.
// Correction IN:  stock in at admin cost -> credit Cost of Fish Sold (reduces COGS).
// Correction OUT: stock out at admin cost -> debit Other Operating Expenses.

export const spoilageSchema = z.object({
  date: z.coerce.date(),
  speciesId: z.string().min(1, 'Select a species.'),
  weightG: z.number().int().positive('Weight must be greater than zero.'),
  notes: z.string().default(''),
});

export async function postSpoilage(ctx: PostCtx, p: z.infer<typeof spoilageSchema>, existingTxId?: string) {
  const accounts = await loadAccounts(ctx);
  const species = await ctx.tx.fishSpecies.findUnique({ where: { id: p.speciesId } });
  if (!species) throw new PostingError('Fish species not found.');
  const st = await requireStock(ctx, p.speciesId, p.weightG, species.name);
  const costCents = Math.round((st.valueCents * p.weightG) / Math.max(st.weightG, 1));
  const unitCostCents = Math.round(costCents / (p.weightG / 1000));

  const move = await ctx.tx.inventoryMove.create({
    data: {
      date: p.date,
      speciesId: p.speciesId,
      direction: 'SPOIL',
      weightG: p.weightG,
      unitCostCents,
      totalCostCents: costCents,
      refType: 'SPOILAGE',
      memo: p.notes || 'Spoilage',
      isDemo: ctx.isDemo,
    },
  });

  const otherExp = mustAccount(accounts, '5110', 'Other operating expenses');
  const inventory = oneByCategory(accounts, 'INVENTORY', 'Fish inventory');
  const je = await createPostedJournal(ctx.tx, {
    date: p.date,
    memo: `Spoilage — ${species.name}`,
    sourceModule: 'INVENTORY',
    sourceType: 'INVENTORY_SPOILAGE',
    lines: [
      { accountId: otherExp.id, debit: costCents, speciesId: p.speciesId, memo: `Spoilage — ${species.name}` },
      { accountId: inventory.id, credit: costCents, speciesId: p.speciesId, memo: 'Stock written off' },
    ],
    isDemo: ctx.isDemo,
  });

  const tr = await finalizeTransaction(ctx, existingTxId, {
    date: p.date,
    type: 'INVENTORY_SPOILAGE',
    amountCents: costCents,
    description: `Spoilage — ${species.name}, ${(p.weightG / 1000).toFixed(1)} kg (MVR ${(costCents / 100).toFixed(2)})${p.notes ? ` — ${p.notes}` : ''}`,
    method: 'Non-cash',
    category: otherExp.id,
    requiresDoc: false,
    journalEntryId: je.id,
  });
  await ctx.tx.inventoryMove.update({ where: { id: move.id }, data: { refId: tr.id } });
  return tr;
}

export const adjustmentSchema = z.object({
  date: z.coerce.date(),
  speciesId: z.string().min(1, 'Select a species.'),
  direction: z.enum(['IN', 'OUT']),
  weightG: z.number().int().positive('Weight must be greater than zero.'),
  unitCostCents: z.number().int().min(0, 'Unit cost is required (use the current average cost for a value-neutral correction).'),
  memo: z.string().default(''),
});

export async function postAdjustment(ctx: PostCtx, p: z.infer<typeof adjustmentSchema>, existingTxId?: string) {
  const accounts = await loadAccounts(ctx);
  const species = await ctx.tx.fishSpecies.findUnique({ where: { id: p.speciesId } });
  if (!species) throw new PostingError('Fish species not found.');
  const costCents = Math.round((p.unitCostCents * p.weightG) / 1000);
  const inventory = oneByCategory(accounts, 'INVENTORY', 'Fish inventory');

  let je;
  if (p.direction === 'IN') {
    const st = await stockState(ctx, p.speciesId);
    const hint = st.weightG > 0 ? st.avgCentsPerKg : p.unitCostCents;
    if (p.unitCostCents === 0) throw new PostingError(`For a value-neutral correction use the current average cost (MVR ${(hint / 100).toFixed(2)}/kg).`);
    const move = await ctx.tx.inventoryMove.create({
      data: {
        date: p.date,
        speciesId: p.speciesId,
        direction: 'IN',
        weightG: p.weightG,
        unitCostCents: p.unitCostCents,
        totalCostCents: costCents,
        refType: 'ADJUSTMENT',
        memo: p.memo || 'Stock correction',
        isDemo: ctx.isDemo,
      },
    });
    const cogs = mustAccount(accounts, '4500', 'Cost of fish sold');
    je = await createPostedJournal(ctx.tx, {
      date: p.date,
      memo: `Stock correction — ${species.name} (+${(p.weightG / 1000).toFixed(1)} kg)`,
      sourceModule: 'INVENTORY',
      sourceType: 'INVENTORY_ADJUSTMENT',
      lines: [
        { accountId: inventory.id, debit: costCents, speciesId: p.speciesId, memo: 'Correction in' },
        { accountId: cogs.id, credit: costCents, speciesId: p.speciesId, memo: 'Correction of cost booked' },
      ],
      isDemo: ctx.isDemo,
    });
    const tr = await finalizeTransaction(ctx, existingTxId, {
      date: p.date,
      type: 'INVENTORY_ADJUSTMENT',
      amountCents: costCents,
      description: `Stock correction — ${species.name}: +${(p.weightG / 1000).toFixed(1)} kg at MVR ${(p.unitCostCents / 100).toFixed(2)}/kg${p.memo ? ` (${p.memo})` : ''}`,
      method: 'Non-cash',
      category: inventory.id,
      requiresDoc: false,
      journalEntryId: je.id,
    });
    await ctx.tx.inventoryMove.update({ where: { id: move.id }, data: { refId: tr.id } });
    return tr;
  }

  // OUT
  await requireStock(ctx, p.speciesId, p.weightG, species.name);
  const move = await ctx.tx.inventoryMove.create({
    data: {
      date: p.date,
      speciesId: p.speciesId,
      direction: 'ADJUST',
      weightG: p.weightG,
      unitCostCents: p.unitCostCents,
      totalCostCents: costCents,
      refType: 'ADJUSTMENT',
      memo: p.memo || 'Stock correction',
      isDemo: ctx.isDemo,
    },
  });
  const otherExp = mustAccount(accounts, '5110', 'Other operating expenses');
  je = await createPostedJournal(ctx.tx, {
    date: p.date,
    memo: `Stock correction — ${species.name} (−${(p.weightG / 1000).toFixed(1)} kg)`,
    sourceModule: 'INVENTORY',
    sourceType: 'INVENTORY_ADJUSTMENT',
    lines: [
      { accountId: otherExp.id, debit: costCents, speciesId: p.speciesId, memo: 'Correction out' },
      { accountId: inventory.id, credit: costCents, speciesId: p.speciesId, memo: 'Correction of stock' },
    ],
    isDemo: ctx.isDemo,
  });
  const tr = await finalizeTransaction(ctx, existingTxId, {
    date: p.date,
    type: 'INVENTORY_ADJUSTMENT',
    amountCents: costCents,
    description: `Stock correction — ${species.name}: −${(p.weightG / 1000).toFixed(1)} kg at MVR ${(p.unitCostCents / 100).toFixed(2)}/kg${p.memo ? ` (${p.memo})` : ''}`,
    method: 'Non-cash',
    category: otherExp.id,
    requiresDoc: false,
    journalEntryId: je.id,
  });
  await ctx.tx.inventoryMove.update({ where: { id: move.id }, data: { refId: tr.id } });
  return tr;
}
