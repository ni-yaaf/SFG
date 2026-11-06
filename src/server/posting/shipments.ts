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
  type PostCtx,
  PostingError,
} from './core';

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

export const shipmentSettlementSchema = z.object({
  shipmentId: z.string().min(1, 'Select the shipment to settle.'),
  settlementDate: z.coerce.date(),
  actualCents: z.number().int().positive('Actual selling proceeds must be greater than zero.'),
  transportCents: z.number().int().min(0).default(0),
  otherDeductionCents: z.number().int().min(0).default(0),
  receivedNowCents: z.number().int().min(0).default(0),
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

  const commission = Math.round((p.actualCents * sh.commissionBp) / 10000);
  const net = p.actualCents - commission - p.transportCents - p.otherDeductionCents;
  if (net < 0) throw new PostingError('Deductions exceed the actual proceeds.');
  if (p.receivedNowCents > net) throw new PostingError('Received now cannot exceed the net settlement.');
  const outstanding = net - p.receivedNowCents;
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
    lines.push({ accountId: bank.glAccountId, debit: p.receivedNowCents, bankAccountId: bank.id, memo: 'Received now' });
  }
  if (outstanding > 0) {
    lines.push({ accountId: ar.id, debit: outstanding, partyType: 'CUSTOMER', partyId: sh.agentId, shipmentId: sh.id, memo: `${agent.name} — settlement due` });
  }
  if (commission > 0) lines.push({ accountId: commissionAcc.id, debit: commission, memo: `Agent commission (${(sh.commissionBp / 100).toFixed(1)}%)` });
  if (p.transportCents > 0) lines.push({ accountId: transportAcc.id, debit: p.transportCents, memo: 'Transport' });
  if (p.otherDeductionCents > 0) lines.push({ accountId: otherAcc.id, debit: p.otherDeductionCents, memo: 'Other deductions' });
  lines.push({ accountId: cogsAcc.id, debit: sh.costOfFishCents, shipmentId: sh.id, memo: 'COGS — settled shipment' });
  lines.push({ accountId: revenue.id, credit: p.actualCents, shipmentId: sh.id, memo: 'Malé fish sales (actual proceeds)' });
  lines.push({ accountId: consignment.id, credit: sh.costOfFishCents, shipmentId: sh.id, memo: 'Consignment closed' });

  const je = await createPostedJournal(ctx.tx, {
    date: p.settlementDate,
    memo: `Settlement of ${sh.shipNo} — ${agent.name}`,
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
      actualCents: p.actualCents,
      commissionCents: commission,
      transportCents: p.transportCents,
      otherDeductionCents: p.otherDeductionCents,
      netSettlementCents: net,
      receivedCents: { increment: p.receivedNowCents },
      outstandingCents: outstanding,
      settledAt: p.settlementDate,
      settlementJournalId: je.id,
      notes: p.notes || sh.notes,
    },
  });

  const tr = await finalizeTransaction(ctx, existingTxId, {
    date: p.settlementDate,
    type: 'SHIPMENT_SETTLEMENT',
    amountCents: p.actualCents,
    description: `Settlement ${sh.shipNo} — ${agent.name}: proceeds MVR ${(p.actualCents / 100).toFixed(2)}, net MVR ${(net / 100).toFixed(2)}${outstanding > 0 ? `, MVR ${(outstanding / 100).toFixed(2)} outstanding` : ''}`,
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
