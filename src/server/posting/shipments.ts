import { z } from 'zod';
import { createPostedJournal } from '../accounting/engine';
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
  type PostCtx,
  PostingError,
} from './core';
import { n } from '@/lib/bigmoney';
import { currencySchema, fxRateSchema, resolveRate, fxToBaseNum } from '../accounting/fx';

// SFG — shipments to Malé agents (consignment model).
// Dispatch:    dr Fish with Agents (1250) / cr Fish Inventory (1300) at cost.
//              No revenue is recognised at dispatch.
// Settlement:  dr Cash/Bank (received now) + dr AR-agent (outstanding) +
//              dr Agent Commissions / Transportation / Other deductions
//              dr COGS / cr Malé Fish Sales (actual proceeds)
//              cr Fish with Agents (consignment closed at cost)
// Net settlement = actual proceeds − commission − transport − other deductions.
// Payments after settlement reduce the agent AR (see sales.ts postCustomerPayment).

export const shipmentLineSchema = z.object({
  speciesId: z.string().min(1, 'Select a species.'),
  pieces: z.number().int().min(0).optional().nullable(),
  weightG: z.number().int().positive('Weight must be greater than zero.'),
  expectedUnitPriceCents: z.number().int().positive('Expected price must be greater than zero.'),
});

export const shipmentDispatchSchema = z.object({
  dispatchDate: z.coerce.date(),
  destination: z.string().default('Malé'),
  agentId: z.string().min(1, 'Select the agent.'),
  dueDate: z.coerce.date().optional().nullable(),
  lines: z.array(shipmentLineSchema).min(1, 'Add at least one species line.'),
  commissionBp: z.number().int().min(0).max(10000).default(0),
  notes: z.string().default(''),
  divisionId: z.string().optional().nullable(),
  divisionScope: z.string().optional().nullable(),
});

export async function postShipmentDispatch(ctx: PostCtx, p: z.infer<typeof shipmentDispatchSchema>, existingTxId?: string) {
  const accounts = await loadAccounts(ctx);
  const agent = await customerRef(ctx, p.agentId);
  if (agent.type !== 'AGENT') throw new PostingError('Shipments are dispatched to agents. Create agents under Customers (type: Agent).');

  let expected = 0;
  const lineRows: { speciesId: string; pieces?: number; weightG: number; expectedUnitPriceCents: number; lineExpectedCents: number }[] = [];
  const seen = new Set<string>();
  for (const l of p.lines) {
    if (seen.has(l.speciesId)) throw new PostingError('Each species may appear only once per shipment.');
    seen.add(l.speciesId);
    const species = await ctx.tx.fishSpecies.findUnique({ where: { id: l.speciesId } });
    if (!species) throw new PostingError('Fish species not found.');
    const lineExpected = Math.round((l.expectedUnitPriceCents * l.weightG) / 1000);
    expected += lineExpected;
    lineRows.push({ speciesId: l.speciesId, pieces: l.pieces ?? undefined, weightG: l.weightG, expectedUnitPriceCents: l.expectedUnitPriceCents, lineExpectedCents: lineExpected });
  }

  // create the shipment record first so stock moves can link to it
  const shipNo = await nextRef(ctx.tx, 'SHP', p.dispatchDate);
  const shipment = await ctx.tx.shipment.create({
    data: {
      shipNo,
      dispatchDate: p.dispatchDate,
      destination: p.destination,
      agentId: p.agentId,
      status: 'DISPATCHED',
      dueDate: p.dueDate ?? null,
      expectedCents: expected,
      commissionBp: p.commissionBp,
      costOfFishCents: 0,
      receivedCents: 0,
      outstandingCents: 0,
      notes: p.notes,
      divisionId: p.divisionId ?? null,
      isDemo: ctx.isDemo,
    },
  });
  for (const l of lineRows) {
    await ctx.tx.shipmentLine.create({
      data: {
        shipmentId: shipment.id,
        speciesId: l.speciesId,
        pieces: l.pieces ?? null,
        weightG: l.weightG,
        expectedUnitPriceCents: l.expectedUnitPriceCents,
        lineExpectedCents: l.lineExpectedCents,
        isDemo: ctx.isDemo,
      },
    });
  }

  // move stock to consignment
  const consignment = oneByCategory(accounts, 'CONSIGNMENT', 'Fish with agents');
  const inventory = oneByCategory(accounts, 'INVENTORY', 'Fish inventory');
  let costOfFish = 0;
  const moved: { speciesId: string; costCents: number }[] = [];
  for (const l of lineRows) {
    const species = (await ctx.tx.fishSpecies.findUnique({ where: { id: l.speciesId } }))!;
    const used = await consumeStock(ctx, {
      date: p.dispatchDate,
      speciesId: l.speciesId,
      speciesName: species.name,
      weightG: l.weightG,
      refType: 'SHIPMENT',
      refId: shipment.id,
      memo: 'Dispatched to agent',
      divisionId: p.divisionId ?? null,
    });
    costOfFish += used.totalCostCents;
    moved.push({ speciesId: l.speciesId, costCents: used.totalCostCents });
  }
  await ctx.tx.shipment.update({ where: { id: shipment.id }, data: { costOfFishCents: costOfFish } });

  const lines: Parameters<typeof createPostedJournal>[1]['lines'] = [];
  for (const m of moved) {
    lines.push({ accountId: consignment.id, debit: m.costCents, speciesId: m.speciesId, shipmentId: shipment.id, memo: 'Fish with agent' });
    lines.push({ accountId: inventory.id, credit: m.costCents, speciesId: m.speciesId, shipmentId: shipment.id, memo: 'Inventory out' });
  }
  const je = await createPostedJournal(ctx.tx, {
    date: p.dispatchDate,
    memo: `Shipment ${shipNo} dispatched to ${agent.name} (${p.destination})`,
    divisionId: p.divisionId ?? null,
    divisionScope: p.divisionScope ?? (p.divisionId ? 'DIVISION' : 'HEAD_OFFICE'),
    sourceModule: 'SHIPMENTS',
    sourceType: 'SHIPMENT',
    sourceId: shipment.id,
    lines,
    isDemo: ctx.isDemo,
  });
  await ctx.tx.shipment.update({ where: { id: shipment.id }, data: { dispatchJournalId: je.id } });

  const tr = await finalizeTransaction(ctx, existingTxId, {
    date: p.dispatchDate,
    type: 'SHIPMENT',
    amountCents: costOfFish,
    description: `Shipment ${shipNo} — ${agent.name} (${p.destination}), ${(lineRows.reduce((s, l) => s + l.weightG, 0) / 1000).toFixed(1)} kg on consignment, expected MVR ${(expected / 100).toFixed(2)}`,
    method: 'Consignment',
    divisionId: p.divisionId ?? null,
    divisionScope: p.divisionScope ?? undefined,
    customerId: p.agentId,
    shipmentId: shipment.id,
    requiresDoc: true,
    journalEntryId: je.id,
  });
  return { transactionId: tr.id, shipNo, shipmentId: shipment.id, expectedCents: expected, costOfFishCents: costOfFish };
}

// Settlement may be in MVR (default) or USD — Malé agents/exporters often
// remit in dollars. Proceeds convert to MVR book value at the settlement
// rate; the outstanding amount is tracked in BOTH currencies so a later USD
// payment settles by its USD amount (realized FX at payment time).
export const shipmentSettlementSchema = z.object({
  shipmentId: z.string().min(1, 'Select the shipment to settle.'),
  settlementDate: z.coerce.date(),
  currency: currencySchema,
  fxRateBp: fxRateSchema,
  actualCents: z.number().int().positive('Actual selling proceeds must be greater than zero.'), // in `currency`
  transportCents: z.number().int().min(0).default(0), // in `currency`
  otherDeductionCents: z.number().int().min(0).default(0), // in `currency`
  receivedNowCents: z.number().int().min(0).default(0), // in `currency`
  bankAccountId: z.string().optional().nullable(),
  reference: z.string().default(''),
  notes: z.string().default(''),
});

export async function postShipmentSettlement(ctx: PostCtx, p: z.infer<typeof shipmentSettlementSchema>, existingTxId?: string) {
  const accounts = await loadAccounts(ctx);
  const sh = await ctx.tx.shipment.findUnique({ where: { id: p.shipmentId } });
  if (!sh) throw new PostingError('Shipment not found.');
  if (sh.status !== 'DISPATCHED') throw new PostingError(`This shipment is already ${sh.status.toLowerCase()}.`);
  const agent = await customerRef(ctx, sh.agentId);
  if (agent.type !== 'AGENT') throw new PostingError('Shipment agent record is invalid.');

  const fx = await resolveRate(ctx.tx, p.settlementDate, p.currency, p.fxRateBp);
  const isUsd = fx.currency === 'USD';
  const rateBp = isUsd ? fx.rateBp : 0;
  const cvt = (x: number) => (isUsd ? fxToBaseNum(x, fx.rateBp) : x);
  const fcMeta = isUsd ? { currency: 'USD' as const, fxRateBp: fx.rateBp } : {};
  const fc = (x: number) => (isUsd ? { fcCents: x } : {});

  // all maths first in the settlement currency, then converted for the books
  const commissionFc = Math.round((p.actualCents * sh.commissionBp) / 10000);
  const netFc = p.actualCents - commissionFc - p.transportCents - p.otherDeductionCents;
  if (netFc < 0) throw new PostingError('Deductions exceed the actual proceeds.');
  if (p.receivedNowCents > netFc) throw new PostingError('Received now cannot exceed the net settlement.');
  const outstandingFc = netFc - p.receivedNowCents;

  const actual = cvt(p.actualCents); // MVR revenue
  const commission = cvt(commissionFc);
  const transport = cvt(p.transportCents);
  const other = cvt(p.otherDeductionCents);
  const receivedNow = cvt(p.receivedNowCents);
  const net = actual - commission - transport - other; // MVR book net
  const outstanding = receivedNow > 0 || outstandingFc > 0 ? net - receivedNow : cvt(outstandingFc);
  const bank = p.receivedNowCents > 0 ? await bankRef(ctx, p.bankAccountId) : null;
  if (p.receivedNowCents > 0 && !p.bankAccountId) throw new PostingError('Money received now needs a cash/bank account.');

  const ar = oneByCategory(accounts, 'AR', 'Accounts receivable');
  const revenue = mustAccount(accounts, '4010', 'Malé fish sales');
  const commissionAcc = mustAccount(accounts, '5040', 'Agent commissions');
  const transportAcc = mustAccount(accounts, '5030', 'Transportation');
  const otherAcc = mustAccount(accounts, '5110', 'Other operating expenses');
  const cogsAcc = mustAccount(accounts, '4500', 'Cost of fish sold');
  const consignment = oneByCategory(accounts, 'CONSIGNMENT', 'Fish with agents');

  const lines: Parameters<typeof createPostedJournal>[1]['lines'] = [];
  if (bank && p.receivedNowCents > 0) {
    // the received-now bank line records what the ACCOUNT holds — a USD settlement
    // received into an MVR account was converted before deposit (line in MVR only)
    const bankFx = bankLineFx(bank, { currency: fx.currency, fcCents: isUsd ? p.receivedNowCents : null, rateBp: isUsd ? rateBp : null });
    lines.push({ accountId: bank.glAccountId, debit: receivedNow, bankAccountId: bank.id, memo: 'Received now', ...bankFx });
  }
  if (outstanding > 0) {
    lines.push({ accountId: ar.id, debit: outstanding, partyType: 'CUSTOMER', partyId: sh.agentId, shipmentId: sh.id, memo: `${agent.name} — settlement due`, ...fcMeta, ...fc(outstandingFc) });
  }
  if (commission > 0) lines.push({ accountId: commissionAcc.id, debit: commission, memo: `Agent commission (${(sh.commissionBp / 100).toFixed(1)}%)`, ...fcMeta, ...fc(commissionFc) });
  if (transport > 0) lines.push({ accountId: transportAcc.id, debit: transport, memo: 'Transport', ...fcMeta, ...fc(p.transportCents) });
  if (other > 0) lines.push({ accountId: otherAcc.id, debit: other, memo: 'Other deductions', ...fcMeta, ...fc(p.otherDeductionCents) });
  lines.push({ accountId: cogsAcc.id, debit: n(sh.costOfFishCents), shipmentId: sh.id, memo: 'COGS — settled shipment' });
  lines.push({ accountId: revenue.id, credit: actual, shipmentId: sh.id, memo: 'Malé fish sales (actual proceeds)', ...fcMeta, ...fc(p.actualCents) });
  lines.push({ accountId: consignment.id, credit: n(sh.costOfFishCents), shipmentId: sh.id, memo: 'Consignment closed' });

  const je = await createPostedJournal(ctx.tx, {
    date: p.settlementDate,
    memo: `Settlement of ${sh.shipNo} — ${agent.name}` + (isUsd ? ` (USD ${(p.actualCents / 100).toFixed(2)} @ ${(fx.rateBp / 10000).toFixed(4)})` : ''),
    divisionId: sh.divisionId ?? null,
    divisionScope: sh.divisionId ? 'DIVISION' : 'HEAD_OFFICE',
    sourceModule: 'SHIPMENTS',
    sourceType: 'SHIPMENT_SETTLEMENT',
    sourceId: sh.id,
    lines,
    isDemo: ctx.isDemo,
  });

  await ctx.tx.shipment.update({
    where: { id: sh.id },
    data: {
      status: 'SETTLED',
      currency: fx.currency,
      fxRateBp: isUsd ? fx.rateBp : null,
      actualCents: actual,
      fcActualCents: isUsd ? p.actualCents : null,
      commissionCents: commission,
      transportCents: transport,
      otherDeductionCents: other,
      netSettlementCents: net,
      fcNetCents: isUsd ? netFc : null,
      fcReceivedCents: isUsd ? p.receivedNowCents : null,
      receivedCents: { increment: receivedNow },
      outstandingCents: outstanding,
      settledAt: p.settlementDate,
      settlementJournalId: je.id,
      notes: p.notes || sh.notes,
    },
  });

  const tr = await finalizeTransaction(ctx, existingTxId, {
    date: p.settlementDate,
    type: 'SHIPMENT_SETTLEMENT',
    amountCents: actual,
    currency: fx.currency,
    fcAmountCents: isUsd ? p.actualCents : null,
    fxRateBp: isUsd ? fx.rateBp : null,
    description: `Settlement ${sh.shipNo} — ${agent.name}: proceeds ${isUsd ? `USD ${(p.actualCents / 100).toFixed(2)} (MVR ${(actual / 100).toFixed(2)})` : `MVR ${(actual / 100).toFixed(2)}`}, net MVR ${(net / 100).toFixed(2)}${outstanding > 0 ? `, MVR ${(outstanding / 100).toFixed(2)} outstanding` : ''}`,
    method: bank ? bank.name + (outstanding > 0 ? ' + credit' : '') : 'Credit',
    bankAccountId: bank?.id ?? null,
    customerId: sh.agentId,
    shipmentId: sh.id,
    requiresDoc: true,
    journalEntryId: je.id,
  });
  return {
    transactionId: tr.id,
    ref: tr.ref,
    shipNo: sh.shipNo,
    netCents: net,
    commissionCents: commission,
    outstandingCents: outstanding,
  };
}
