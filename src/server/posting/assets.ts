import { z } from 'zod';
import { createPostedJournal } from '../accounting/engine';
import { ASSET_CATEGORY_ACCOUNT } from '@/lib/types';
import { nextRef } from '../refs';
import {
  bankLineFx,
  bankRef,
  finalizeTransaction,
  loadAccounts,
  mustAccount,
  oneByCategory,
  supplierRef,
  type PostCtx,
  PostingError,
} from './core';
import { n } from '@/lib/bigmoney';

// SFG — assets. Straight-line depreciation, monthly runs, maintenance log.

export const assetPurchaseSchema = z.object({
  date: z.coerce.date(),
  name: z.string().min(1, 'Asset name is required.'),
  category: z.string().min(1, 'Select a category.'),
  costCents: z.number().int().positive('Cost must be greater than zero.'),
  usefulLifeMonths: z.number().int().min(1, 'Useful life must be at least 1 month.'),
  residualCents: z.number().int().min(0).default(0),
  paidNowCents: z.number().int().min(0).optional(),
  bankAccountId: z.string().optional().nullable(),
  supplierId: z.string().optional().nullable(),
  divisionId: z.string().optional().nullable(),
  notes: z.string().default(''),
});

export async function postAssetPurchase(ctx: PostCtx, p: z.infer<typeof assetPurchaseSchema>, existingTxId?: string) {
  const accounts = await loadAccounts(ctx);
  const glCode = ASSET_CATEGORY_ACCOUNT[p.category] ?? '1450';
  const assetAcc = mustAccount(accounts, glCode, 'Fixed asset');
  if (p.residualCents > p.costCents) throw new PostingError('Residual value cannot exceed the cost.');
  const paidNow = Math.min(p.paidNowCents ?? p.costCents, p.costCents);
  const onCredit = p.costCents - paidNow;
  if (paidNow > 0 && !p.bankAccountId) throw new PostingError('Cash paid now needs a cash/bank account.');
  if (onCredit > 0 && !p.supplierId) throw new PostingError('The unpaid part needs a supplier (credit).');
  const bank = paidNow > 0 ? await bankRef(ctx, p.bankAccountId) : null;
  const supplier = onCredit > 0 ? await supplierRef(ctx, p.supplierId!) : null;
  // currency compatibility first — asset purchases are MVR-denominated: a USD
  // account cannot pay them directly; reject before the asset record is created
  const bankFx = bank && paidNow > 0 ? bankLineFx(bank, { currency: 'MVR', fcCents: null, rateBp: null }) : {};
  const ap = oneByCategory(accounts, 'AP', 'Accounts payable');

  const asset = await ctx.tx.asset.create({
    data: {
      name: p.name,
      category: p.category,
      purchaseDate: p.date,
      costCents: p.costCents,
      usefulLifeMonths: p.usefulLifeMonths,
      residualCents: p.residualCents,
      method: 'STRAIGHT_LINE',
      status: 'ACTIVE',
      accountId: assetAcc.id,
      divisionId: p.divisionId ?? null,
      notes: p.notes,
      isDemo: ctx.isDemo,
    },
  });

  const lines: Parameters<typeof createPostedJournal>[1]['lines'] = [
    { accountId: assetAcc.id, debit: p.costCents, assetId: asset.id, memo: `${p.name} (${p.category.toLowerCase()})` },
  ];
  if (bank && paidNow > 0) {
    // asset purchases are MVR-denominated: a USD account cannot pay them
    // directly (bankLineFx rejects the mismatch with an actionable message)
    lines.push({ accountId: bank!.glAccountId, credit: paidNow, bankAccountId: bank!.id, memo: 'Paid from ' + bank!.name, ...bankFx });
  }
  if (onCredit > 0 && supplier) {
    lines.push({ accountId: ap.id, credit: onCredit, partyType: 'SUPPLIER', partyId: supplier.id, memo: 'On credit' });
  }
  const je = await createPostedJournal(ctx.tx, {
    date: p.date,
    memo: `Asset purchase — ${p.name}`,
    divisionId: p.divisionId ?? null,
    divisionScope: p.divisionId ? 'DIVISION' : 'HEAD_OFFICE',
    sourceModule: 'ASSETS',
    sourceType: 'ASSET_PURCHASE',
    sourceId: asset.id,
    lines,
    isDemo: ctx.isDemo,
  });

  const method = bank ? bank!.name + (onCredit > 0 ? ' + credit' : '') : 'Credit';
  return finalizeTransaction(ctx, existingTxId, {
    date: p.date,
    type: 'ASSET_PURCHASE',
    amountCents: p.costCents,
    description: `Asset purchase — ${p.name} (${p.category.toLowerCase()}), life ${p.usefulLifeMonths} months`,
    method,
    bankAccountId: bank?.id ?? null,
    divisionId: p.divisionId ?? null,
    supplierId: supplier?.id ?? null,
    category: assetAcc.id,
    requiresDoc: true,
    journalEntryId: je.id,
  });
}

export interface DepResult {
  transactionId: string;
  period: string;
  assets: { name: string; amountCents: number }[];
  totalCents: number;
}

/** Run straight-line depreciation for a month across active assets. */
export async function runDepreciation(ctx: PostCtx, period: string, existingTxId?: string): Promise<DepResult> {
  const accounts = await loadAccounts(ctx);
  const depExp = mustAccount(accounts, '5100', 'Depreciation');
  const accum = oneByCategory(accounts, 'ACC_DEP', 'Accumulated depreciation');
  const [y, m] = period.split('-').map(Number);
  if (!y || !m) throw new PostingError('Period must look like 2026-08.');
  const periodDate = new Date(y, m - 1, 28); // posted within the month

  const assets = await ctx.tx.asset.findMany({ where: { status: 'ACTIVE' } });
  const lines: Parameters<typeof createPostedJournal>[1]['lines'] = [];
  const applied: { name: string; amountCents: number }[] = [];
  let total = 0;
  for (const a of assets) {
    const existing = await ctx.tx.depRun.findUnique({ where: { assetId_period: { assetId: a.id, period } } });
    if (existing) continue;
    const depreciable = n(a.costCents) - n(a.residualCents);
    const existingRuns = await ctx.tx.depRun.findMany({ where: { assetId: a.id } });
    const alreadyTaken = existingRuns.reduce((s, r) => s + n(r.amountCents), 0);
    const remaining = depreciable - alreadyTaken;
    if (remaining <= 0) continue;
    const monthly = Math.round(depreciable / a.usefulLifeMonths);
    const amount = Math.min(monthly, remaining);
    if (amount <= 0) continue;
    await ctx.tx.depRun.create({
      data: { assetId: a.id, period, amountCents: amount, isDemo: ctx.isDemo },
    });
    lines.push({ accountId: depExp.id, debit: amount, assetId: a.id, memo: `Depreciation — ${a.name}` });
    lines.push({ accountId: accum.id, credit: amount, assetId: a.id, memo: `Accum. dep. — ${a.name}` });
    applied.push({ name: a.name, amountCents: amount });
    total += amount;
  }
  if (applied.length === 0) throw new PostingError(`No assets need depreciation for ${period}. Either already run or fully depreciated.`);
  const je = await createPostedJournal(ctx.tx, {
    date: periodDate,
    memo: `Depreciation — ${period}`,
    sourceModule: 'ASSETS',
    sourceType: 'DEPRECIATION',
    lines,
    isDemo: ctx.isDemo,
  });
  await ctx.tx.depRun.updateMany({ where: { period, journalEntryId: null }, data: { journalEntryId: je.id } });

  const tr = await finalizeTransaction(ctx, existingTxId, {
    date: periodDate,
    type: 'DEPRECIATION',
    amountCents: total,
    description: `Depreciation ${period} — ${applied.length} asset(s), MVR ${(total / 100).toFixed(2)}`,
    method: 'Non-cash',
    category: depExp.id,
    requiresDoc: false,
    journalEntryId: je.id,
  });
  return { transactionId: tr.id, period, assets: applied, totalCents: total };
}

export const maintenanceSchema = z.object({
  assetId: z.string().min(1, 'Select an asset.'),
  date: z.coerce.date(),
  description: z.string().min(1, 'Describe the maintenance.'),
  costCents: z.number().int().min(0).default(0),
  bankAccountId: z.string().optional().nullable(),
});

export async function postMaintenance(ctx: PostCtx, p: z.infer<typeof maintenanceSchema>, existingTxId?: string) {
  const accounts = await loadAccounts(ctx);
  const asset = await ctx.tx.asset.findUnique({ where: { id: p.assetId } });
  if (!asset) throw new PostingError('Asset not found.');
  const bank = p.costCents > 0 ? await bankRef(ctx, p.bankAccountId, p.costCents > 0) : null;
  if (p.costCents > 0 && !p.bankAccountId) throw new PostingError('Maintenance cost needs a cash/bank account.');

  const lines: Parameters<typeof createPostedJournal>[1]['lines'] = [];
  let jeId: string | null = null;
  if (p.costCents > 0 && bank) {
    const maintenance = mustAccount(accounts, '5070', 'Maintenance');
    const je = await createPostedJournal(ctx.tx, {
      date: p.date,
      memo: `Maintenance — ${asset.name}`,
      sourceModule: 'ASSETS',
      sourceType: 'MAINTENANCE',
      sourceId: asset.id,
      lines: [
        { accountId: maintenance.id, debit: p.costCents, assetId: asset.id, memo: p.description },
        { accountId: bank!.glAccountId, credit: p.costCents, bankAccountId: bank!.id, memo: 'Paid from ' + bank!.name },
      ],
      isDemo: ctx.isDemo,
    });
    jeId = je.id;
  }
  await ctx.tx.maintenanceLog.create({
    data: {
      assetId: asset.id,
      date: p.date,
      description: p.description,
      costCents: p.costCents,
      isDemo: ctx.isDemo,
    },
  });
  if (jeId) {
    const maintenance = mustAccount(accounts, '5070', 'Maintenance');
    return finalizeTransaction(ctx, existingTxId, {
      date: p.date,
      type: 'EXPENSE',
      amountCents: p.costCents,
      description: `Maintenance — ${asset.name}: ${p.description}`,
      method: bank!.name,
      bankAccountId: bank!.id,
      category: maintenance.id,
      requiresDoc: false,
      journalEntryId: jeId,
    });
  }
  // zero-cost maintenance: log only, no transaction, no journal entry
  return null;
}
