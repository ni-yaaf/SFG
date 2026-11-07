import type { Prisma, Transaction } from '@prisma/client';
import { db } from '@/lib/db';
import { reverseJournal } from '../accounting/engine';
import { nextRef } from '../refs';
import { deallocatePayment, deallocateSupplierPayment, stockState, undoLoanPayment, type PostCtx, PostingError } from './core';
import { n } from '@/lib/bigmoney';

// SFG — reversal engine. Posted transactions are NEVER edited or deleted.
// A reversal creates a mirrored journal entry (linked both ways) plus a
// REVERSAL transaction, and undoes domain side effects with guardrails so
// the ledger, subledgers and stock never go negative or inconsistent.

type Client = Prisma.TransactionClient;

export interface ReversalResult {
  reversalTransactionId: string;
  reversalRef: string;
  journalRef: string;
  originalRef: string;
}

export async function reverseTransaction(
  client: Client,
  transactionId: string,
  actor: string
): Promise<ReversalResult> {
  const t = await client.transaction.findUnique({ where: { id: transactionId } });
  if (!t) throw new PostingError('Transaction not found.');
  if (t.status === 'DRAFT') throw new PostingError('Drafts are discarded, not reversed. Delete the draft instead.');
  if (t.status === 'REVERSED') throw new PostingError(`This transaction was already reversed.`);
  if (t.type === 'REVERSAL') throw new PostingError('A reversal cannot itself be reversed. Post a correcting entry instead.');
  if (!t.journalEntryId) throw new PostingError('This transaction has no journal entry to reverse.');

  const ctx: PostCtx = { tx: client, isDemo: t.isDemo, actor };
  const reversalDate = new Date();

  await undoDomainEffects(ctx, t);

  const je = await reverseJournal(client, t.journalEntryId, {
    date: reversalDate,
    memo: `Reversal of ${t.ref} (${t.description.slice(0, 80)})`,
    isDemo: t.isDemo,
  });

  const ref = await nextRef(client, 'TX', reversalDate);
  const reversal = await client.transaction.create({
    data: {
      ref,
      date: reversalDate,
      type: 'REVERSAL',
      amountCents: t.amountCents,
      description: `Reversal of ${t.ref} — ${t.description}`,
      method: t.method,
      bankAccountId: t.bankAccountId,
      divisionId: t.divisionId,
      divisionScope: t.divisionScope,
      category: t.category,
      customerId: t.customerId,
      supplierId: t.supplierId,
      loanId: t.loanId,
      shipmentId: t.shipmentId,
      tripId: t.tripId,
      saleId: t.saleId,
      invoiceId: t.invoiceId,
      status: 'POSTED',
      reversalOfId: t.id,
      requiresDoc: false,
      postedAt: new Date(),
      journalEntryId: je.id,
      isDemo: t.isDemo,
    },
  });
  await client.transaction.update({
    where: { id: t.id },
    data: { status: 'REVERSED', reversedAt: reversalDate, reversedById: reversal.id },
  });
  await client.auditLog.create({
    data: {
      actor,
      action: 'REVERSE',
      entity: 'Transaction',
      entityId: t.id,
      summary: `Reversed ${t.ref} via ${reversal.ref} (JE ${je.ref})`,
      isDemo: t.isDemo,
    },
  });
  return { reversalTransactionId: reversal.id, reversalRef: reversal.ref, journalRef: je.ref, originalRef: t.ref };
}

async function undoDomainEffects(ctx: PostCtx, t: Transaction) {
  switch (t.type) {
    case 'FISH_SALE': {
      const sale = t.saleId ? await ctx.tx.sale.findUnique({ where: { id: t.saleId } }) : null;
      if (!sale) throw new PostingError('Original sale record not found.');
      if (sale.allocatedCents > 0) {
        throw new PostingError('Payments were already received against this sale. Reverse those payments first.');
      }
      // restore stock: mirror the sale's OUT moves back in
      const moves = await ctx.tx.inventoryMove.findMany({ where: { refType: 'SALE', refId: sale.id } });
      for (const m of moves) {
        const st = await stockState(ctx, m.speciesId);
        if (st.weightG < m.weightG) {
          throw new PostingError('Cannot reverse this sale: the fish has since been sold or consumed. Record a correcting entry instead.');
        }
        await ctx.tx.inventoryMove.create({
          data: {
            date: new Date(),
            speciesId: m.speciesId,
            direction: 'IN',
            weightG: m.weightG,
            unitCostCents: m.unitCostCents,
            totalCostCents: m.totalCostCents,
            refType: 'REVERSAL',
            refId: t.id,
            memo: `Reversal of ${sale.saleNo}`,
            isDemo: t.isDemo,
          },
        });
      }
      await ctx.tx.sale.update({ where: { id: sale.id }, data: { status: 'REVERSED' } });
      if (sale.invoiceId) {
        const inv = await ctx.tx.invoice.findUnique({ where: { id: sale.invoiceId } });
        if (inv && inv.paidCents > 0) throw new PostingError('Invoice has payments recorded. Reverse the payments first.');
        if (inv) await ctx.tx.invoice.update({ where: { id: inv.id }, data: { status: 'VOID' } });
      }
      return;
    }
    case 'FISH_PURCHASE': {
      const moves = await ctx.tx.inventoryMove.findMany({ where: { refType: 'PURCHASE', refId: t.id } });
      for (const m of moves) {
        const st = await stockState(ctx, m.speciesId);
        if (st.weightG < m.weightG) {
          throw new PostingError('Cannot reverse this purchase: the fish has since been sold or consumed.');
        }
        await ctx.tx.inventoryMove.create({
          data: {
            date: new Date(),
            speciesId: m.speciesId,
            direction: 'OUT',
            weightG: m.weightG,
            unitCostCents: m.unitCostCents,
            totalCostCents: m.totalCostCents,
            refType: 'REVERSAL',
            refId: t.id,
            memo: 'Reversal of purchase',
            isDemo: t.isDemo,
          },
        });
      }
      return;
    }
    case 'FISHING_TRIP': {
      const trip = t.tripId ? await ctx.tx.fishingTrip.findUnique({ where: { id: t.tripId } }) : null;
      if (!trip) throw new PostingError('Original trip record not found.');
      if (trip.status === 'REVERSED') throw new PostingError('Trip already reversed.');
      const catches = await ctx.tx.tripCatch.findMany({ where: { tripId: trip.id } });
      for (const c of catches) {
        const st = await stockState(ctx, c.speciesId);
        if (st.weightG < c.weightG) {
          throw new PostingError('Cannot reverse this trip: its catch has since been sold or consumed.');
        }
        await ctx.tx.inventoryMove.create({
          data: {
            date: new Date(),
            speciesId: c.speciesId,
            direction: 'OUT',
            weightG: c.weightG,
            unitCostCents: Math.round(n(c.allocatedCostCents) / Math.max(c.weightG / 1000, 1)),
            totalCostCents: n(c.allocatedCostCents),
            refType: 'REVERSAL',
            refId: t.id,
            memo: `Reversal of ${trip.tripNo}`,
            isDemo: t.isDemo,
          },
        });
      }
      await ctx.tx.fishingTrip.update({ where: { id: trip.id }, data: { status: 'REVERSED' } });
      return;
    }
    case 'SHIPMENT': {
      const sh = t.shipmentId ? await ctx.tx.shipment.findUnique({ where: { id: t.shipmentId } }) : null;
      if (!sh) throw new PostingError('Original shipment record not found.');
      if (sh.status !== 'DISPATCHED') throw new PostingError(`This shipment is ${sh.status.toLowerCase()} and cannot be reversed.`);
      const moves = await ctx.tx.inventoryMove.findMany({ where: { refType: 'SHIPMENT', refId: sh.id } });
      for (const m of moves) {
        const st = await stockState(ctx, m.speciesId);
        if (st.weightG < m.weightG) throw new PostingError('Cannot return the consignment to stock: insufficient stock of that species.');
        await ctx.tx.inventoryMove.create({
          data: {
            date: new Date(),
            speciesId: m.speciesId,
            direction: 'IN',
            weightG: m.weightG,
            unitCostCents: m.unitCostCents,
            totalCostCents: m.totalCostCents,
            refType: 'REVERSAL',
            refId: t.id,
            memo: `Reversal of ${sh.shipNo}`,
            isDemo: t.isDemo,
          },
        });
      }
      await ctx.tx.shipment.update({ where: { id: sh.id }, data: { status: 'REVERSED' } });
      return;
    }
    case 'SHIPMENT_SETTLEMENT': {
      const sh = t.shipmentId ? await ctx.tx.shipment.findUnique({ where: { id: t.shipmentId } }) : null;
      if (!sh) throw new PostingError('Original shipment record not found.');
      const payments = await ctx.tx.shipmentPayment.findMany({ where: { shipmentId: sh.id } });
      if (payments.length > 0) {
        throw new PostingError('Payments were already received against this settlement. Reverse those payments first.');
      }
      await ctx.tx.shipment.update({
        where: { id: sh.id },
        data: {
          status: 'DISPATCHED',
          actualCents: null,
          commissionCents: 0,
          transportCents: 0,
          otherDeductionCents: 0,
          netSettlementCents: 0,
          receivedCents: 0,
          outstandingCents: 0,
          settledAt: null,
          settlementJournalId: null,
        },
      });
      return;
    }
    case 'CUSTOMER_PAYMENT': {
      // agent payment: restore shipment outstanding
      if (t.shipmentId) {
        const sh = await ctx.tx.shipment.findUnique({ where: { id: t.shipmentId } });
        if (!sh) throw new PostingError('Shipment not found.');
        const pay = await ctx.tx.shipmentPayment.findFirst({ where: { transactionId: t.id } });
        if (pay) {
          // USD outstanding the original payment had reduced:
          //  - a USD payment reduced it by its USD amount;
          //  - an MVR payment (conversion) reduced it by the MVR amount at the
          //    shipment's settlement rate — recompute symmetrically here.
          let fcDecrement = 0;
          if (sh.currency === 'USD' && sh.fxRateBp) {
            fcDecrement =
              t.fcAmountCents != null
                ? n(t.fcAmountCents)
                : Math.min(Math.round((n(pay.amountCents) * 10000) / sh.fxRateBp), Math.max(n(sh.fcNetCents) - n(sh.fcReceivedCents), 0));
          }
          await ctx.tx.shipment.update({
            where: { id: sh.id },
            data: {
              receivedCents: { decrement: pay.amountCents },
              outstandingCents: { increment: pay.amountCents },
              // a USD agent payment also reduced the USD-denominated outstanding
              ...(fcDecrement > 0 ? { fcReceivedCents: { decrement: fcDecrement } } : {}),
            },
          });
          await ctx.tx.shipmentPayment.delete({ where: { id: pay.id } });
        }
        return;
      }
      await deallocatePayment(ctx, t.id);
      return;
    }
    case 'SUPPLIER_PAYMENT': {
      await deallocateSupplierPayment(ctx, t.id);
      return;
    }
    case 'LOAN_RECEIVED':
    case 'LOAN_ISSUED': {
      const loan = t.loanId ? await ctx.tx.loan.findUnique({ where: { id: t.loanId } }) : null;
      if (!loan) throw new PostingError('Loan record not found.');
      const payments = await ctx.tx.loanPayment.findMany({ where: { loanId: loan.id } });
      if (payments.length > 0) throw new PostingError('This loan has repayments recorded. Reverse the repayments first.');
      await ctx.tx.loan.update({ where: { id: loan.id }, data: { status: 'REVERSED' } });
      await ctx.tx.loanInstallment.updateMany({ where: { loanId: loan.id }, data: { status: 'PENDING' } });
      return;
    }
    case 'LOAN_REPAYMENT': {
      const pay = await ctx.tx.loanPayment.findFirst({ where: { transactionId: t.id } });
      if (!pay) throw new PostingError('Loan payment record not found.');
      await undoLoanPayment(ctx, { loanId: pay.loanId, principalCents: n(pay.principalCents), interestCents: n(pay.interestCents) });
      const loan = await ctx.tx.loan.findUnique({ where: { id: pay.loanId } });
      if (loan && loan.status === 'SETTLED') {
        await ctx.tx.loan.update({ where: { id: loan.id }, data: { status: 'ACTIVE' } });
      }
      await ctx.tx.loanPayment.delete({ where: { id: pay.id } });
      return;
    }
    case 'ASSET_PURCHASE': {
      // find the asset created by this transaction: the JE line carries assetId
      const lines = await ctx.tx.journalLine.findMany({ where: { entryId: t.journalEntryId ?? '', assetId: { not: null } } });
      const assetId = lines[0]?.assetId;
      const asset = assetId ? await ctx.tx.asset.findUnique({ where: { id: assetId } }) : null;
      if (!asset) throw new PostingError('Original asset record not found.');
      const depRuns = await ctx.tx.depRun.findMany({ where: { assetId: asset.id } });
      if (depRuns.length > 0) throw new PostingError('This asset has depreciation recorded. Reverse the depreciation runs first.');
      await ctx.tx.asset.update({ where: { id: asset.id }, data: { status: 'REVERSED' } });
      return;
    }
    case 'DEPRECIATION': {
      // delete the dep runs created by this JE (the mirrored entry keeps the audit trail)
      const runs = await ctx.tx.depRun.findMany({ where: { journalEntryId: t.journalEntryId ?? '' } });
      for (const r of runs) {
        await ctx.tx.depRun.delete({ where: { id: r.id } });
      }
      return;
    }
    case 'INVENTORY_SPOILAGE':
    case 'INVENTORY_ADJUSTMENT': {
      const moves = await ctx.tx.inventoryMove.findMany({ where: { refId: t.id } });
      for (const m of moves) {
        if (m.direction === 'IN') {
          // undo an inbound correction: remove stock
          const st = await stockState(ctx, m.speciesId);
          if (st.weightG < m.weightG) throw new PostingError('Cannot reverse: the corrected stock has since been consumed.');
          await ctx.tx.inventoryMove.create({
            data: {
              date: new Date(), speciesId: m.speciesId, direction: 'OUT', weightG: m.weightG,
              unitCostCents: m.unitCostCents, totalCostCents: m.totalCostCents,
              refType: 'REVERSAL', refId: t.id, memo: 'Reversal', isDemo: t.isDemo,
            },
          });
        } else {
          // restore written-off / corrected-out stock
          await ctx.tx.inventoryMove.create({
            data: {
              date: new Date(), speciesId: m.speciesId, direction: 'IN', weightG: m.weightG,
              unitCostCents: m.unitCostCents, totalCostCents: m.totalCostCents,
              refType: 'REVERSAL', refId: t.id, memo: 'Reversal', isDemo: t.isDemo,
            },
          });
        }
      }
      return;
    }
    default:
      // simple monetary entries need no domain undo
      return;
  }
}

/** convenience wrapper for API routes */
export function reverseTransactionDb(transactionId: string, actor: string) {
  return db.$transaction((tx) => reverseTransaction(tx, transactionId, actor), { timeout: 30000 });
}
