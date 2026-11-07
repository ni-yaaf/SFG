import { z } from 'zod';
import { createPostedJournal } from '../accounting/engine';
import { nextRef } from '../refs';
import {
  addStock,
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

// SFG — fishing trips. Trip costs (fuel + other) are capitalised into inventory
// by allocating the total cost across the catch by weight share, giving each
// species a cost per kg. A trip with no catch is expensed directly.

export const tripCatchSchema = z.object({
  speciesId: z.string().min(1, 'Select a species.'),
  weightG: z.number().int().positive('Catch weight must be greater than zero.'),
  pieces: z.number().int().min(0).optional().nullable(),
});

export const fishingTripSchema = z.object({
  startDate: z.coerce.date(),
  endDate: z.coerce.date().optional().nullable(),
  vessel: z.string().min(1, 'Vessel name is required.'),
  assetId: z.string().optional().nullable(),
  crew: z.string().default(''),
  fuelCents: z.number().int().min(0).default(0),
  otherCents: z.number().int().min(0).default(0),
  paidNowCents: z.number().int().min(0).optional(),
  bankAccountId: z.string().optional().nullable(),
  supplierId: z.string().optional().nullable(),
  catches: z.array(tripCatchSchema).default([]),
  notes: z.string().default(''),
  divisionId: z.string().optional().nullable(),
  divisionScope: z.string().optional().nullable(),
});

export interface TripResult {
  transactionId: string;
  ref: string;
  tripNo: string;
  totalCostCents: number;
  totalWeightG: number;
  costPerKgCents: number;
}

export async function postFishingTrip(ctx: PostCtx, p: z.infer<typeof fishingTripSchema>, existingTxId?: string): Promise<TripResult> {
  const accounts = await loadAccounts(ctx);
  const totalCost = p.fuelCents + p.otherCents;
  if (totalCost <= 0) throw new PostingError('Record the trip costs (fuel and/or other) before posting.');
  const totalWeightG = p.catches.reduce((s, c) => s + c.weightG, 0);
  if (totalWeightG === 0 && p.catches.length > 0) throw new PostingError('Catch weights must be greater than zero.');

  const paidNow = Math.min(p.paidNowCents ?? totalCost, totalCost);
  const onCredit = totalCost - paidNow;
  if (paidNow > 0 && !p.bankAccountId) throw new PostingError('Cash paid for the trip needs a cash/bank account.');
  if (onCredit > 0 && !p.supplierId) throw new PostingError('The unpaid part of the trip cost needs a supplier (credit).');
  const bank = paidNow > 0 ? await bankRef(ctx, p.bankAccountId) : null;
  const supplier = onCredit > 0 ? await supplierRef(ctx, p.supplierId!) : null;
  // currency compatibility first — trip costs are MVR-denominated: a USD account
  // cannot pay them directly; reject before any trip/stock records are created
  const bankFx = bank && paidNow > 0 ? bankLineFx(bank, { currency: 'MVR', fcCents: null, rateBp: null }) : {};

  const tripNo = await nextRef(ctx.tx, 'TRIP', p.startDate);
  let costPerKg = 0;

  if (p.catches.length > 0) {
    // allocate cost by weight share -> species unit costs
    const allocation: { speciesId: string; weightG: number; pieces?: number; costCents: number; unitCostCents: number }[] = [];
    let assigned = 0;
    for (let i = 0; i < p.catches.length; i++) {
      const c = p.catches[i];
      const isLast = i === p.catches.length - 1;
      const cost = isLast ? totalCost - assigned : Math.round((totalCost * c.weightG) / totalWeightG);
      assigned += cost;
      allocation.push({
        speciesId: c.speciesId,
        weightG: c.weightG,
        pieces: c.pieces ?? undefined,
        costCents: cost,
        unitCostCents: Math.round(cost / (c.weightG / 1000)),
      });
    }
    costPerKg = totalWeightG > 0 ? Math.round(totalCost / (totalWeightG / 1000)) : 0;
    const trip = await ctx.tx.fishingTrip.create({
      data: {
        tripNo,
        startDate: p.startDate,
        endDate: p.endDate ?? null,
        vessel: p.vessel,
        assetId: p.assetId ?? null,
        crew: p.crew,
        fuelCents: p.fuelCents,
        otherCents: p.otherCents,
        totalWeightG,
        costPerKgCents: costPerKg,
        durationHours: p.endDate ? Math.max(1, Math.round(((p.endDate.getTime() - p.startDate.getTime()) / 3600000))) : null,
        notes: p.notes,
        divisionId: p.divisionId ?? null,
        status: 'POSTED',
        isDemo: ctx.isDemo,
      },
    });
    for (const a of allocation) {
      await ctx.tx.tripCatch.create({
        data: {
          tripId: trip.id,
          speciesId: a.speciesId,
          weightG: a.weightG,
          pieces: a.pieces ?? null,
          allocatedCostCents: a.costCents,
          isDemo: ctx.isDemo,
        },
      });
    }
    for (const a of allocation) {
      const species = await ctx.tx.fishSpecies.findUnique({ where: { id: a.speciesId } });
      if (!species) throw new PostingError('Fish species not found.');
      await addStock(ctx, {
        date: p.startDate,
        speciesId: a.speciesId,
        weightG: a.weightG,
        unitCostCents: a.unitCostCents,
        exactTotalCents: a.costCents,
        refType: 'TRIP',
        refId: trip.id,
        memo: `Catch from ${p.vessel}`,
        divisionId: p.divisionId ?? null,
      });
    }

    const inventory = oneByCategory(accounts, 'INVENTORY', 'Fish inventory');
    const ap = oneByCategory(accounts, 'AP', 'Accounts payable');
    const lines: Parameters<typeof createPostedJournal>[1]['lines'] = [
      { accountId: inventory.id, debit: totalCost, memo: `Catch capitalised — ${p.vessel}` },
    ];
    if (bank && paidNow > 0) {
      // trip costs are MVR-denominated: a USD account cannot pay them directly
      // (bankLineFx rejects the mismatch with an actionable message)
      lines.push({ accountId: bank!.glAccountId, credit: paidNow, bankAccountId: bank!.id, memo: 'Trip costs paid', ...bankFx });
    }
    if (onCredit > 0 && supplier) {
      lines.push({ accountId: ap.id, credit: onCredit, partyType: 'SUPPLIER', partyId: supplier.id, memo: 'Trip costs on credit' });
    }
    const je = await createPostedJournal(ctx.tx, {
      date: p.startDate,
      memo: `Fishing trip ${tripNo} — ${p.vessel}`,
      divisionId: p.divisionId ?? null,
      divisionScope: p.divisionScope ?? (p.divisionId ? 'DIVISION' : 'HEAD_OFFICE'),
      sourceModule: 'FISHERY',
      sourceType: 'FISHING_TRIP',
      sourceId: trip.id,
      lines,
      isDemo: ctx.isDemo,
    });
    await ctx.tx.fishingTrip.update({ where: { id: trip.id }, data: { journalEntryId: je.id } });

    const method = bank ? bank!.name + (onCredit > 0 ? ' + credit' : '') : 'Credit';
    const tr = await finalizeTransaction(ctx, existingTxId, {
      date: p.startDate,
      type: 'FISHING_TRIP',
      amountCents: totalCost,
      description: `Fishing trip ${tripNo} — ${p.vessel}, ${(totalWeightG / 1000).toFixed(1)} kg catch, cost MVR ${(costPerKg / 100).toFixed(2)}/kg`,
      method,
      bankAccountId: bank?.id ?? null,
      divisionId: p.divisionId ?? null,
      divisionScope: p.divisionScope ?? undefined,
      supplierId: supplier?.id ?? null,
      tripId: trip.id,
      requiresDoc: true,
      journalEntryId: je.id,
    });
    return { transactionId: tr.id, ref: tr.ref, tripNo, totalCostCents: totalCost, totalWeightG, costPerKgCents: costPerKg };
  }

  // no catch: expense the trip directly
  const fuel = mustAccount(accounts, '5000', 'Fuel');
  const supplies = mustAccount(accounts, '5010', 'Fishing supplies');
  const ap = oneByCategory(accounts, 'AP', 'Accounts payable');
  const lines: Parameters<typeof createPostedJournal>[1]['lines'] = [];
  if (p.fuelCents > 0) lines.push({ accountId: fuel.id, debit: p.fuelCents, memo: `Fuel — ${p.vessel}` });
  if (p.otherCents > 0) lines.push({ accountId: supplies.id, debit: p.otherCents, memo: `Supplies — ${p.vessel}` });
  if (bank && paidNow > 0) {
    // trip costs are MVR-denominated: a USD account cannot pay them directly
    lines.push({ accountId: bank!.glAccountId, credit: paidNow, bankAccountId: bank!.id, memo: 'Trip costs paid', ...bankFx });
  }
  if (onCredit > 0 && supplier) {
    lines.push({ accountId: ap.id, credit: onCredit, partyType: 'SUPPLIER', partyId: supplier.id, memo: 'Trip costs on credit' });
  }
  const trip = await ctx.tx.fishingTrip.create({
    data: {
      tripNo,
      startDate: p.startDate,
      endDate: p.endDate ?? null,
      vessel: p.vessel,
      assetId: p.assetId ?? null,
      crew: p.crew,
      fuelCents: p.fuelCents,
      otherCents: p.otherCents,
      totalWeightG: 0,
      costPerKgCents: 0,
      notes: p.notes,
      divisionId: p.divisionId ?? null,
      status: 'POSTED',
      isDemo: ctx.isDemo,
    },
  });
  const je = await createPostedJournal(ctx.tx, {
    date: p.startDate,
    memo: `Fishing trip ${tripNo} — ${p.vessel} (no catch, costs expensed)`,
    divisionId: p.divisionId ?? null,
    divisionScope: p.divisionScope ?? (p.divisionId ? 'DIVISION' : 'HEAD_OFFICE'),
    sourceModule: 'FISHERY',
    sourceType: 'FISHING_TRIP',
    sourceId: trip.id,
    lines,
    isDemo: ctx.isDemo,
  });
  await ctx.tx.fishingTrip.update({ where: { id: trip.id }, data: { journalEntryId: je.id } });
  const method = bank ? bank!.name + (onCredit > 0 ? ' + credit' : '') : 'Credit';
  const tr = await finalizeTransaction(ctx, existingTxId, {
    date: p.startDate,
    type: 'FISHING_TRIP',
    amountCents: totalCost,
    description: `Fishing trip ${tripNo} — ${p.vessel} (no catch; costs expensed)`,
    method,
    bankAccountId: bank?.id ?? null,
    divisionId: p.divisionId ?? null,
    divisionScope: p.divisionScope ?? undefined,
    supplierId: supplier?.id ?? null,
    tripId: trip.id,
    requiresDoc: true,
    journalEntryId: je.id,
  });
  return { transactionId: tr.id, ref: tr.ref, tripNo, totalCostCents: totalCost, totalWeightG: 0, costPerKgCents: 0 };
}
