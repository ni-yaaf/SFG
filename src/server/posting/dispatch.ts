import { z } from 'zod';
import { db } from '@/lib/db';
import { TX_TYPE_LABELS } from '@/lib/types';
import { AccountingError } from '../accounting/engine';
import { createDraftTransaction, PostingError, type PostCtx } from './core';
import { postCapitalContribution, postOwnersWithdrawal, postIncome, postExpense, postBankCharge, postBankInterest, postBankDeposit, postBankWithdrawal, postTransfer, bankOpSchema, capitalSchema, expenseSchema, incomeSchema, bankChargeSchema } from './entries';
import { postFishSale, postCustomerPayment, fishSaleSchema, customerPaymentSchema } from './sales';
import { postFishPurchase, fishPurchaseSchema } from './purchases';
import { postFishingTrip, fishingTripSchema } from './fishery';
import { postShipmentDispatch, postShipmentSettlement, shipmentDispatchSchema, shipmentSettlementSchema } from './shipments';
import { postLoanReceived, postLoanIssued, postLoanRepayment, loanReceivedSchema, loanIssuedSchema, loanRepaymentSchema } from './loans';
import { postAssetPurchase, assetPurchaseSchema } from './assets';
import { postSpoilage, postAdjustment, spoilageSchema, adjustmentSchema } from './inventory';
import { postSupplierPayment, supplierPaymentSchema } from './parties';

// SFG — central posting dispatch. All entry creation flows through here:
// daily entry forms, recurring generation, CSV import, demo seeding, tests.

// services return their domain result; every result carries transactionId and ref (mapped below)
type ServiceFn = (ctx: PostCtx, payload: any, existingTxId?: string) => Promise<Record<string, any> | null>;

interface EntryDef {
  service: ServiceFn;
  schema: z.ZodType<any>;
  requiresDoc: boolean;
}

export const ENTRY_DEFS: Record<string, EntryDef> = {
  INCOME: { service: postIncome, schema: incomeSchema, requiresDoc: false },
  EXPENSE: { service: postExpense, schema: expenseSchema, requiresDoc: true },
  FISH_SALE: { service: postFishSale, schema: fishSaleSchema, requiresDoc: false },
  FISH_PURCHASE: { service: postFishPurchase, schema: fishPurchaseSchema, requiresDoc: true },
  FISHING_TRIP: { service: postFishingTrip, schema: fishingTripSchema, requiresDoc: true },
  SHIPMENT: { service: postShipmentDispatch, schema: shipmentDispatchSchema, requiresDoc: true },
  SHIPMENT_SETTLEMENT: { service: postShipmentSettlement, schema: shipmentSettlementSchema, requiresDoc: true },
  CUSTOMER_PAYMENT: { service: postCustomerPayment, schema: customerPaymentSchema, requiresDoc: false },
  SUPPLIER_PAYMENT: { service: postSupplierPayment, schema: supplierPaymentSchema, requiresDoc: false },
  LOAN_RECEIVED: { service: postLoanReceived, schema: loanReceivedSchema, requiresDoc: true },
  LOAN_ISSUED: { service: postLoanIssued, schema: loanIssuedSchema, requiresDoc: true },
  LOAN_REPAYMENT: { service: postLoanRepayment, schema: loanRepaymentSchema, requiresDoc: false },
  BANK_DEPOSIT: { service: postBankDeposit, schema: bankOpSchema, requiresDoc: false },
  BANK_WITHDRAWAL: { service: postBankWithdrawal, schema: bankOpSchema, requiresDoc: false },
  TRANSFER: { service: postTransfer, schema: bankOpSchema, requiresDoc: false },
  BANK_CHARGE: { service: postBankCharge, schema: bankChargeSchema, requiresDoc: true },
  BANK_INTEREST: { service: postBankInterest, schema: bankChargeSchema, requiresDoc: false },
  CAPITAL_CONTRIBUTION: { service: postCapitalContribution, schema: capitalSchema, requiresDoc: false },
  OWNERS_WITHDRAWAL: { service: postOwnersWithdrawal, schema: capitalSchema, requiresDoc: false },
  ASSET_PURCHASE: { service: postAssetPurchase, schema: assetPurchaseSchema, requiresDoc: true },
  INVENTORY_SPOILAGE: { service: postSpoilage, schema: spoilageSchema, requiresDoc: false },
  INVENTORY_ADJUSTMENT: { service: postAdjustment, schema: adjustmentSchema, requiresDoc: false },
};

export interface SubmitResult {
  transactionId: string;
  ref: string;
  status: 'DRAFT' | 'POSTED';
  type: string;
  description: string;
  extra?: Record<string, unknown>;
}

export interface SubmitOptions {
  actor: string;
  isDemo?: boolean;
  draft?: boolean;
  /** description override (used by recurring/import) */
  description?: string;
  externalRef?: string | null;
  /** internal: recurring rule link */
  recurringId?: string;
}

function draftDescription(type: string, payload: any): string {
  const p = payload ?? {};
  const base = TX_TYPE_LABELS[type] ?? type;
  return String(p.description || p.notes || p.memo || base).slice(0, 140) || base;
}

export function validateEntry(type: string, payload: unknown): { ok: true; data: any } | { ok: false; error: string } {
  const def = ENTRY_DEFS[type];
  if (!def) return { ok: false, error: `Unknown entry type: ${type}` };
  const parsed = def.schema.safeParse(payload);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue.path.join('.');
    return { ok: false, error: `${issue.message}${path ? ` (${path})` : ''}` };
  }
  return { ok: true, data: parsed.data };
}

/** Create an entry: either a reviewable DRAFT (payload stored) or post immediately. */
export async function submitEntry(type: string, rawPayload: unknown, opts: SubmitOptions): Promise<SubmitResult> {
  const def = ENTRY_DEFS[type];
  if (!def) throw new PostingError(`Unknown entry type: ${type}`);
  const v = validateEntry(type, rawPayload);
  if (!v.ok) throw new PostingError(v.error);
  const payload = v.data;

  const isDemo = opts.isDemo ?? false;
  return db.$transaction(
    async (tx) => {
      const ctx: PostCtx = { tx, isDemo, actor: opts.actor };
      if (opts.draft) {
        const description = opts.description ?? draftDescription(type, payload);
        const t = await createDraftTransaction(ctx, {
          date: payload.date ?? payload.startDate ?? new Date(),
          type,
          amountCents: payload.amountCents ?? 0,
          description,
          method: payload.bankAccountId ? '—' : null,
          bankAccountId: payload.bankAccountId ?? null,
          divisionId: payload.divisionId ?? null,
          divisionScope: payload.divisionScope ?? undefined,
          category: payload.expenseAccountId ?? payload.incomeAccountId ?? null,
          customerId: payload.customerId ?? null,
          supplierId: payload.supplierId ?? null,
          loanId: payload.loanId ?? null,
          shipmentId: payload.shipmentId ?? null,
          externalRef: opts.externalRef ?? null,
          requiresDoc: def.requiresDoc,
          payload,
        });
        await tx.auditLog.create({
          data: {
            actor: opts.actor,
            action: 'CREATE',
            entity: 'Transaction',
            entityId: t.id,
            summary: `Draft ${t.ref} — ${description}`,
            isDemo,
          },
        });
        return {
          transactionId: t.id,
          ref: t.ref,
          status: 'DRAFT' as const,
          type,
          description,
        };
      }
      const res = await def.service(ctx, payload, undefined);
      if (!res) throw new PostingError('The entry produced no transaction.');
      const txId = res.transactionId ?? res.id;
      const txRef = res.ref ?? res.tripNo ?? res.shipNo ?? res.saleNo ?? '';
      await tx.auditLog.create({
        data: {
          actor: opts.actor,
          action: 'POST',
          entity: 'Transaction',
          entityId: txId,
          summary: `Posted ${txRef} — ${draftDescription(type, payload)}`,
          isDemo,
        },
      });
      return {
        transactionId: txId,
        ref: txRef,
        status: 'POSTED' as const,
        type,
        description: draftDescription(type, payload),
        extra: res as Record<string, unknown>,
      };
    },
    { timeout: 30000 }
  );
}

/** Post a previously saved draft through its original payload. */
export async function postDraft(transactionId: string, actor: string): Promise<SubmitResult> {
  const t = await db.transaction.findUnique({ where: { id: transactionId } });
  if (!t) throw new PostingError('Draft not found.');
  if (t.status !== 'DRAFT') throw new PostingError(`Only drafts can be posted. This transaction is ${t.status.toLowerCase()}.`);
  const type = t.type;
  const def = ENTRY_DEFS[type];
  if (!def) throw new PostingError(`Cannot post draft of type ${type}.`);
  const raw = t.payloadJson ? JSON.parse(t.payloadJson) : null;
  if (!raw) throw new PostingError('The draft payload is missing; discard and re-enter it.');
  // re-validate on post: coerces dates etc. exactly like a fresh submission
  const v = validateEntry(type, raw);
  if (!v.ok) throw new PostingError(`The draft is invalid: ${v.error}`);
  const payload = v.data;
  return db.$transaction(
    async (tx) => {
      const ctx: PostCtx = { tx, isDemo: t.isDemo, actor };
      const res = await def.service(ctx, payload, t.id);
      if (!res) throw new PostingError('The entry produced no transaction.');
      // drop the draft payload (now posted)
      await tx.recurringRun.updateMany({ where: { transactionId: t.id }, data: { status: 'POSTED' } });
      await tx.auditLog.create({
        data: {
          actor,
          action: 'POST',
          entity: 'Transaction',
          entityId: t.id,
          summary: `Posted draft ${t.ref} (was drafted ${t.createdAt.toISOString().slice(0, 10)})`,
          isDemo: t.isDemo,
        },
      });
      return {
        transactionId: t.id,
        ref: t.ref,
        status: 'POSTED' as const,
        type,
        description: t.description,
      };
    },
    { timeout: 30000 }
  );
}

/** Discard a draft (never a posted transaction). */
export async function discardDraft(transactionId: string, actor: string): Promise<void> {
  const t = await db.transaction.findUnique({ where: { id: transactionId } });
  if (!t) throw new PostingError('Draft not found.');
  if (t.status !== 'DRAFT') throw new PostingError('Posted transactions cannot be deleted. Reverse them instead.');
  await db.$transaction(async (tx) => {
    await tx.recurringRun.deleteMany({ where: { transactionId: t.id } });
    await tx.transaction.delete({ where: { id: t.id } });
    await tx.auditLog.create({
      data: { actor, action: 'DELETE', entity: 'Transaction', entityId: t.id, summary: `Discarded draft ${t.ref}`, isDemo: t.isDemo },
    });
  });
}

export { AccountingError };
