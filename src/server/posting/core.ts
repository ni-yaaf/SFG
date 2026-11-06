import type { Prisma } from '@prisma/client';
import type { LineSpec } from '../accounting/engine';

// SFG — shared posting context & helpers. All posting services run inside a
// single db.$transaction; every helper takes the tx client from ctx.

export interface PostCtx {
  tx: Prisma.TransactionClient;
  isDemo: boolean;
  actor: string;
}

export interface BankRef {
  id: string;
  name: string;
  glAccountId: string;
}

export class PostingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PostingError';
  }
}

// ---------- accounts ----------
export interface AccountMap {
  byCode: Record<string, { id: string; code: string; name: string; type: string; category: string }>;
  byCategory: Record<string, { id: string; code: string; name: string; type: string; category: string }[]>;
}

export async function loadAccounts(ctx: PostCtx): Promise<AccountMap> {
  const rows = await ctx.tx.account.findMany({ where: { isActive: true } });
  const byCode: AccountMap['byCode'] = {};
  const byCategory: AccountMap['byCategory'] = {};
  for (const r of rows) {
    byCode[r.code] = r;
    (byCategory[r.category] ||= []).push(r);
  }
  return { byCode, byCategory };
}

export function mustAccount(map: AccountMap, code: string, label: string) {
  const a = map.byCode[code];
  if (!a) throw new PostingError(`System account ${code} (${label}) is missing. Re-run setup.`);
  return a;
}

export function oneByCategory(map: AccountMap, category: string, label: string) {
  const list = map.byCategory[category];
  if (!list?.length) throw new PostingError(`System account category ${category} (${label}) is missing.`);
  return list[0];
}

// ---------- bank accounts ----------
export async function bankRef(ctx: PostCtx, bankAccountId?: string | null, required = true): Promise<BankRef | null> {
  if (!bankAccountId) {
    if (required) throw new PostingError('A cash or bank account is required for this entry.');
    return null;
  }
  const ba = await ctx.tx.bankAccount.findUnique({ where: { id: bankAccountId } });
  if (!ba || !ba.isActive) throw new PostingError('Cash/bank account not found or inactive.');
  if (!ba.accountId) throw new PostingError(`Bank account "${ba.name}" has no GL account. Re-run setup.`);
  return { id: ba.id, name: ba.name, glAccountId: ba.accountId };
}

// ---------- parties ----------
export async function customerRef(ctx: PostCtx, id: string) {
  const c = await ctx.tx.customer.findUnique({ where: { id } });
  if (!c) throw new PostingError('Customer not found.');
  return c;
}

export async function supplierRef(ctx: PostCtx, id: string) {
  const s = await ctx.tx.supplier.findUnique({ where: { id } });
  if (!s) throw new PostingError('Supplier not found.');
  return s;
}

// ---------- inventory (weighted average) ----------
export interface StockState {
  weightG: number;
  valueCents: number;
  avgCentsPerKg: number; // floor(value/weight); 0 when empty
}

export async function stockState(ctx: PostCtx, speciesId: string): Promise<StockState> {
  const moves = await ctx.tx.inventoryMove.findMany({ where: { speciesId }, orderBy: { date: 'asc' } });
  let w = 0;
  let v = 0;
  for (const m of moves) {
    if (m.direction === 'IN') {
      w += m.weightG;
      v += m.totalCostCents;
    } else {
      // OUT / SPOIL / ADJUST at the cost recorded on the move
      w -= m.weightG;
      v -= m.totalCostCents;
    }
  }
  return {
    weightG: w,
    valueCents: v,
    avgCentsPerKg: w > 0 ? Math.floor(v / (w / 1000)) : 0,
  };
}

export async function requireStock(ctx: PostCtx, speciesId: string, weightG: number, speciesName: string) {
  const st = await stockState(ctx, speciesId);
  if (st.weightG < weightG) {
    throw new PostingError(
      `Insufficient stock for ${speciesName}: on hand ${(st.weightG / 1000).toFixed(1)} kg, entry needs ${(weightG / 1000).toFixed(1)} kg. Negative inventory is not allowed.`
    );
  }
  return st;
}

/** Consume stock at weighted-average cost. Returns cost values for the JE. */
export async function consumeStock(
  ctx: PostCtx,
  args: {
    date: Date;
    speciesId: string;
    speciesName: string;
    weightG: number;
    refType: string;
    refId?: string;
    memo?: string;
    divisionId?: string | null;
  }
): Promise<{ moveId: string; unitCostCents: number; totalCostCents: number }> {
  const st = await requireStock(ctx, args.speciesId, args.weightG, args.speciesName);
  const totalCostCents = Math.round((st.valueCents * args.weightG) / Math.max(st.weightG, 1));
  const unitCostCents = args.weightG > 0 ? Math.round(totalCostCents / (args.weightG / 1000)) : st.avgCentsPerKg;
  const move = await ctx.tx.inventoryMove.create({
    data: {
      date: args.date,
      speciesId: args.speciesId,
      direction: 'OUT',
      weightG: args.weightG,
      unitCostCents,
      totalCostCents,
      refType: args.refType,
      refId: args.refId ?? null,
      memo: args.memo ?? '',
      divisionId: args.divisionId ?? null,
      isDemo: ctx.isDemo,
    },
  });
  return { moveId: move.id, unitCostCents, totalCostCents };
}

/** Add stock at a given cost per kg. */
export async function addStock(
  ctx: PostCtx,
  args: {
    date: Date;
    speciesId: string;
    weightG: number;
    unitCostCents: number; // per kg (display/rate figure)
    exactTotalCents?: number; // authoritative total; avoids double-rounding drift
    refType: string;
    refId?: string;
    memo?: string;
    divisionId?: string | null;
  }
): Promise<{ moveId: string; totalCostCents: number }> {
  if (args.weightG <= 0) throw new PostingError('Stock weight must be greater than zero.');
  if (args.unitCostCents < 0) throw new PostingError('Stock cost cannot be negative.');
  const totalCostCents = args.exactTotalCents ?? Math.round((args.unitCostCents * args.weightG) / 1000);
  const move = await ctx.tx.inventoryMove.create({
    data: {
      date: args.date,
      speciesId: args.speciesId,
      direction: 'IN',
      weightG: args.weightG,
      unitCostCents: args.unitCostCents,
      totalCostCents,
      refType: args.refType,
      refId: args.refId ?? null,
      memo: args.memo ?? '',
      divisionId: args.divisionId ?? null,
      isDemo: ctx.isDemo,
    },
  });
  return { moveId: move.id, totalCostCents };
}

// ---------- FIFO allocation: customer payments -> open credit sales ----------
export interface AllocationResult {
  allocations: { saleId: string; invoiceId?: string; amountCents: number }[];
  unallocatedCents: number;
}

export async function allocateCustomerPayment(
  ctx: PostCtx,
  args: { paymentTxId: string; customerId: string; amountCents: number; date: Date }
): Promise<AllocationResult> {
  const open = await ctx.tx.sale.findMany({
    where: { customerId: args.customerId, status: 'POSTED', onCreditCents: { gt: 0 } },
    orderBy: { date: 'asc' },
  });
  let remaining = args.amountCents;
  const allocations: AllocationResult['allocations'] = [];
  for (const s of open) {
    if (remaining <= 0) break;
    const openAmt = s.onCreditCents - s.allocatedCents;
    if (openAmt <= 0) continue;
    const take = Math.min(openAmt, remaining);
    await ctx.tx.sale.update({
      where: { id: s.id },
      data: { allocatedCents: { increment: take } },
    });
    if (s.invoiceId) {
      const inv = await ctx.tx.invoice.findUnique({ where: { id: s.invoiceId } });
      if (inv && inv.status !== 'VOID') {
        const newPaid = inv.paidCents + take;
        await ctx.tx.invoice.update({
          where: { id: inv.id },
          data: {
            paidCents: newPaid,
            status: newPaid >= inv.totalCents ? 'PAID' : newPaid > 0 ? 'PARTIAL' : inv.status,
          },
        });
      }
    }
    await ctx.tx.allocation.create({
      data: {
        kind: 'AR',
        paymentTxId: args.paymentTxId,
        saleId: s.id,
        invoiceId: s.invoiceId ?? null,
        amountCents: take,
        isDemo: ctx.isDemo,
      },
    });
    allocations.push({ saleId: s.id, invoiceId: s.invoiceId ?? undefined, amountCents: take });
    remaining -= take;
  }
  return { allocations, unallocatedCents: Math.max(remaining, 0) };
}

/** undo allocations of a payment (used by reversal) */
export async function deallocatePayment(ctx: PostCtx, paymentTxId: string): Promise<void> {
  const rows = await ctx.tx.allocation.findMany({ where: { paymentTxId, kind: 'AR' } });
  for (const r of rows) {
    if (r.saleId) {
      await ctx.tx.sale.update({ where: { id: r.saleId }, data: { allocatedCents: { decrement: r.amountCents } } });
    }
    if (r.invoiceId) {
      const inv = await ctx.tx.invoice.findUnique({ where: { id: r.invoiceId } });
      if (inv) {
        const newPaid = Math.max(inv.paidCents - r.amountCents, 0);
        await ctx.tx.invoice.update({
          where: { id: inv.id },
          data: { paidCents: newPaid, status: newPaid >= inv.totalCents && inv.totalCents > 0 ? 'PAID' : newPaid > 0 ? 'PARTIAL' : 'ISSUED' },
        });
      }
    }
    await ctx.tx.allocation.delete({ where: { id: r.id } });
  }
}

// ---------- FIFO allocation: supplier payments -> open credit transactions ----------
export async function allocateSupplierPayment(
  ctx: PostCtx,
  args: { paymentTxId: string; supplierId: string; amountCents: number }
): Promise<AllocationResult> {
  // open AP = credit transactions with this supplier (they have method 'Credit')
  const open = await ctx.tx.transaction.findMany({
    where: { supplierId: args.supplierId, status: 'POSTED' },
    orderBy: { date: 'asc' },
  });
  let remaining = args.amountCents;
  const allocations: AllocationResult['allocations'] = [];
  for (const t of open) {
    if (remaining <= 0) break;
    if (t.method !== 'Credit' || !t.supplierId) continue;
    const existing = await ctx.tx.allocation.findMany({ where: { txId: t.id, kind: 'AP' } });
    const allocated = existing.reduce((s, r) => s + r.amountCents, 0);
    const openAmt = t.amountCents - allocated;
    if (openAmt <= 0) continue;
    const take = Math.min(openAmt, remaining);
    await ctx.tx.allocation.create({
      data: {
        kind: 'AP',
        paymentTxId: args.paymentTxId,
        txId: t.id,
        amountCents: take,
        isDemo: ctx.isDemo,
      },
    });
    allocations.push({ saleId: t.id, amountCents: take });
    remaining -= take;
  }
  return { allocations, unallocatedCents: Math.max(remaining, 0) };
}

export async function deallocateSupplierPayment(ctx: PostCtx, paymentTxId: string): Promise<void> {
  const rows = await ctx.tx.allocation.findMany({ where: { paymentTxId, kind: 'AP' } });
  for (const r of rows) {
    await ctx.tx.allocation.delete({ where: { id: r.id } });
  }
}

// ---------- loans ----------
export interface InstallmentPlan {
  seq: number;
  dueDate: Date;
  principalCents: number;
  interestCents: number;
}

/** flat/simple interest schedule; interest per installment on original principal */
export function buildSchedule(
  principalCents: number,
  interestBp: number,
  termMonths: number,
  installmentEvery: number,
  startDate: Date
): InstallmentPlan[] {
  if (termMonths <= 0 || principalCents <= 0) return [];
  const count = Math.max(Math.floor(termMonths / Math.max(installmentEvery, 1)), 1);
  const principalPer = Math.floor(principalCents / count);
  const remainder = principalCents - principalPer * count;
  const out: InstallmentPlan[] = [];
  for (let i = 1; i <= count; i++) {
    const due = new Date(startDate.getFullYear(), startDate.getMonth() + i * installmentEvery, startDate.getDate());
    const p = i === count ? principalPer + remainder : principalPer;
    const interest = Math.round((principalCents * interestBp) / 10000 / 12 / installmentEvery);
    out.push({ seq: i, dueDate: due, principalCents: p, interestCents: interest });
  }
  return out;
}

/** apply a repayment FIFO across installments; returns unapplied amounts */
export async function applyLoanPayment(
  ctx: PostCtx,
  args: { loanId: string; principalCents: number; interestCents: number }
): Promise<{ principalLeft: number; interestLeft: number }> {
  const rows = await ctx.tx.loanInstallment.findMany({
    where: { loanId: args.loanId },
    orderBy: { seq: 'asc' },
  });
  let p = args.principalCents;
  let i = args.interestCents;
  for (const r of rows) {
    if (p <= 0 && i <= 0) break;
    const openP = r.principalCents - r.paidPrincipalCents;
    const openI = r.interestCents - r.paidInterestCents;
    const takeP = Math.min(openP, p);
    const takeI = Math.min(openI, i);
    if (takeP > 0 || takeI > 0) {
      const np = r.paidPrincipalCents + takeP;
      const ni = r.paidInterestCents + takeI;
      const paid = np >= r.principalCents && ni >= r.interestCents;
      await ctx.tx.loanInstallment.update({
        where: { id: r.id },
        data: {
          paidPrincipalCents: np,
          paidInterestCents: ni,
          status: paid ? 'PAID' : np > 0 || ni > 0 ? 'PARTIAL' : r.status,
        },
      });
    }
    p -= takeP;
    i -= takeI;
  }
  return { principalLeft: Math.max(p, 0), interestLeft: Math.max(i, 0) };
}

export async function undoLoanPayment(
  ctx: PostCtx,
  args: { loanId: string; principalCents: number; interestCents: number }
): Promise<void> {
  const rows = await ctx.tx.loanInstallment.findMany({ where: { loanId: args.loanId }, orderBy: { seq: 'desc' } });
  let p = args.principalCents;
  let i = args.interestCents;
  for (const r of rows) {
    if (p <= 0 && i <= 0) break;
    const takeP = Math.min(r.paidPrincipalCents, p);
    const takeI = Math.min(r.paidInterestCents, i);
    if (takeP > 0 || takeI > 0) {
      const np = r.paidPrincipalCents - takeP;
      const ni = r.paidInterestCents - takeI;
      await ctx.tx.loanInstallment.update({
        where: { id: r.id },
        data: {
          paidPrincipalCents: np,
          paidInterestCents: ni,
          status: np <= 0 && ni <= 0 ? 'PENDING' : np >= r.principalCents && ni >= r.interestCents ? 'PAID' : 'PARTIAL',
        },
      });
    }
    p -= takeP;
    i -= takeI;
  }
}

export async function loanBalance(ctx: PostCtx, loanId: string) {
  const loan = await ctx.tx.loan.findUnique({ where: { id: loanId } });
  if (!loan) throw new PostingError('Loan not found.');
  const pays = await ctx.tx.loanPayment.findMany({ where: { loanId } });
  const installments = await ctx.tx.loanInstallment.findMany({ where: { loanId } });
  const paidPrincipal = pays.reduce((s, p) => s + p.principalCents, 0);
  const paidInterest = pays.reduce((s, p) => s + p.interestCents, 0);
  const scheduledInterest = installments.reduce((s, r) => s + r.interestCents, 0);
  return {
    loan,
    scheduledInterestCents: scheduledInterest,
    remainingPrincipalCents: loan.principalCents - paidPrincipal,
    remainingInterestCents: Math.max(scheduledInterest - paidInterest, 0),
    paidPrincipalCents: paidPrincipal,
    paidInterestCents: paidInterest,
  };
}

// ---------- transaction wrapper ----------
export async function finalizeTransaction(
  ctx: PostCtx,
  existingId: string | null | undefined,
  data: {
    date: Date;
    type: string;
    amountCents: number;
    description: string;
    method?: string | null;
    bankAccountId?: string | null;
    divisionId?: string | null;
    divisionScope?: string;
    category?: string | null;
    customerId?: string | null;
    supplierId?: string | null;
    loanId?: string | null;
    shipmentId?: string | null;
    tripId?: string | null;
    saleId?: string | null;
    invoiceId?: string | null;
    externalRef?: string | null;
    requiresDoc: boolean;
    journalEntryId?: string | null;
    payloadJson?: string | null;
  }
) {
  const common = {
    date: data.date,
    type: data.type,
    amountCents: data.amountCents,
    description: data.description,
    method: data.method ?? null,
    bankAccountId: data.bankAccountId ?? null,
    divisionId: data.divisionId ?? null,
    divisionScope: data.divisionScope ?? (data.divisionId ? 'DIVISION' : 'HEAD_OFFICE'),
    category: data.category ?? null,
    customerId: data.customerId ?? null,
    supplierId: data.supplierId ?? null,
    loanId: data.loanId ?? null,
    shipmentId: data.shipmentId ?? null,
    tripId: data.tripId ?? null,
    saleId: data.saleId ?? null,
    invoiceId: data.invoiceId ?? null,
    externalRef: data.externalRef ?? null,
    requiresDoc: data.requiresDoc,
    isDemo: ctx.isDemo,
  };
  if (existingId) {
    return ctx.tx.transaction.update({
      where: { id: existingId },
      data: { ...common, status: 'POSTED', postedAt: new Date(), journalEntryId: data.journalEntryId ?? null, payloadJson: null },
    });
  }
  const { nextRef } = await import('../refs');
  const ref = await nextRef(ctx.tx, 'TX', data.date);
  return ctx.tx.transaction.create({
    data: { ...common, ref, status: 'POSTED', postedAt: new Date(), journalEntryId: data.journalEntryId ?? null, payloadJson: null },
  });
}

/** create a DRAFT transaction holding its payload for later review/post */
export async function createDraftTransaction(
  ctx: PostCtx,
  data: {
    date: Date;
    type: string;
    amountCents: number;
    description: string;
    method?: string | null;
    bankAccountId?: string | null;
    divisionId?: string | null;
    divisionScope?: string;
    category?: string | null;
    customerId?: string | null;
    supplierId?: string | null;
    loanId?: string | null;
    shipmentId?: string | null;
    tripId?: string | null;
    saleId?: string | null;
    invoiceId?: string | null;
    externalRef?: string | null;
    requiresDoc: boolean;
    payload: unknown;
  }
) {
  const { nextRef } = await import('../refs');
  const ref = await nextRef(ctx.tx, 'TX', data.date);
  return ctx.tx.transaction.create({
    data: {
      ref,
      date: data.date,
      type: data.type,
      amountCents: data.amountCents,
      description: data.description,
      method: data.method ?? null,
      bankAccountId: data.bankAccountId ?? null,
      divisionId: data.divisionId ?? null,
      divisionScope: data.divisionScope ?? (data.divisionId ? 'DIVISION' : 'HEAD_OFFICE'),
      category: data.category ?? null,
      customerId: data.customerId ?? null,
      supplierId: data.supplierId ?? null,
      loanId: data.loanId ?? null,
      shipmentId: data.shipmentId ?? null,
      tripId: data.tripId ?? null,
      saleId: data.saleId ?? null,
      invoiceId: data.invoiceId ?? null,
      externalRef: data.externalRef ?? null,
      requiresDoc: data.requiresDoc,
      status: 'DRAFT',
      payloadJson: JSON.stringify(data.payload),
      isDemo: ctx.isDemo,
    },
  });
}
