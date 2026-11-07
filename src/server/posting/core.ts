import type { Prisma } from '@prisma/client';
import { n } from '@/lib/bigmoney';
import type { LineSpec } from '../accounting/engine';
import { fxToBase } from '../accounting/fx';

// SFG — shared posting context & helpers. All posting services run inside a
// single db.$transaction; every helper takes the tx client from ctx.
//
// Money columns are 64-bit (BigInt): values read from the database are
// converted to JS numbers with n() exactly once, at the boundary below.

export interface PostCtx {
  tx: Prisma.TransactionClient;
  isDemo: boolean;
  actor: string;
}

export interface BankRef {
  id: string;
  name: string;
  glAccountId: string;
  currency: string;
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

// one-shot per process: older databases miss newer system accounts (e.g. the
// FX accounts) — add them idempotently before the first posting needs them
let coaEnsured = false;

export async function loadAccounts(ctx: PostCtx): Promise<AccountMap> {
  if (!coaEnsured) {
    const { ensureSystemAccounts } = await import('../accounting/coa');
    await ensureSystemAccounts(ctx.tx);
    coaEnsured = true;
  }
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
  return { id: ba.id, name: ba.name, glAccountId: ba.accountId, currency: ba.currency };
}

// ---------- bank-account currency compatibility ----------
// A bank journal line records what the ACCOUNT actually holds, in the
// account's own currency. This is enforced for EVERY posting that touches a
// bank/cash account:
//  - entry currency == account currency → NATIVE. When both are USD the line
//    carries the original USD amount (fcCents) + rate, so the account's USD
//    holding is tracked, revaluable (4211) and exchangeable.
//  - USD entry into an MVR account → CONVERTED BEFORE DEPOSIT: the counter-
//    party or bank converted the money; SFG received MVR and never held USD.
//    The bank line is booked in MVR only — it must NOT claim USD holdings.
//    The conversion evidence (USD amount + rate) lives on the Transaction and
//    in the entry memo; realized FX vs an earlier USD booking (AR/AP/loan)
//    still posts to 4210.
//  - MVR entry into a USD account → REJECTED. A USD account holds USD; an MVR
//    amount flowing through it is always a conversion whose USD leg is
//    unknown here. Enter the amount in USD instead (the app converts at the
//    chosen rate), or exchange between accounts with a Transfer + rate.
export interface BankFxSpec {
  currency?: 'USD';
  fcCents?: number;
  fxRateBp?: number;
}

export function bankLineFx(
  bank: Pick<BankRef, 'name' | 'currency'>,
  entry: { currency: 'MVR' | 'USD'; fcCents: number | null; rateBp: number | null }
): BankFxSpec {
  if (entry.currency === 'USD') {
    if (bank.currency === 'USD') {
      if (entry.fcCents == null || !entry.rateBp) {
        throw new PostingError('A USD entry needs its USD amount and the exchange rate used.');
      }
      return { currency: 'USD', fcCents: entry.fcCents, fxRateBp: entry.rateBp };
    }
    if (bank.currency && bank.currency !== 'MVR') {
      throw new PostingError(`“${bank.name}” is a ${bank.currency} account — only MVR and USD accounts are supported.`);
    }
    // converted before deposit — the MVR account never held USD
    return {};
  }
  // MVR entry
  if (bank.currency === 'USD') {
    throw new PostingError(
      `“${bank.name}” holds US dollars: enter this amount in USD (the app converts it to MVR at the selected rate), or choose an MVR account. To exchange between accounts use a Transfer with a rate.`
    );
  }
  return {};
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
      v += n(m.totalCostCents);
    } else {
      // OUT / SPOIL / ADJUST at the cost recorded on the move
      w -= m.weightG;
      v -= n(m.totalCostCents);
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
// Currency-aware: a USD payment settles USD-denominated credit sales by their
// USD amount (releasing AR at each sale's booking rate and recognising the
// realized FX difference), then settles MVR sales by MVR book value. A MVR
// payment settles everything by MVR book value (USD sales' USD outstanding is
// reduced by the MVR amount converted at the sale's booking rate).
export interface AllocationResult {
  allocations: { saleId: string; invoiceId?: string; amountCents: number; fcAmountCents?: number }[];
  unallocatedCents: number;
  /** realized FX gain(+)/loss(−) from settling USD receivables at today's rate */
  fxDeltaCents: number;
}

export async function allocateCustomerPayment(
  ctx: PostCtx,
  args: {
    paymentTxId: string;
    customerId: string;
    amountCents: number; // MVR book value of the payment
    date: Date;
    /** when the payment itself was received in USD */
    fcPaidCents?: number | null;
    fxRateBp?: number | null; // rate at payment date
  }
): Promise<AllocationResult> {
  const open = await ctx.tx.sale.findMany({
    where: { customerId: args.customerId, status: 'POSTED', onCreditCents: { gt: 0 } },
    orderBy: { date: 'asc' },
  });
  const rateNow = args.fcPaidCents != null ? args.fxRateBp ?? 0 : 0;
  let remainingMvr = args.amountCents;
  let remainingFc = args.fcPaidCents ?? 0;
  const allocations: AllocationResult['allocations'] = [];
  let fxDelta = 0;

  const applyToSale = async (
    s: (typeof open)[number],
    bookRelease: number,
    fcAmount: number | null,
    cashPortionMvr: number
  ) => {
    await ctx.tx.sale.update({
      where: { id: s.id },
      data: {
        allocatedCents: { increment: bookRelease },
        ...(fcAmount != null && s.currency === 'USD' ? { fcAllocatedCents: { increment: fcAmount } } : {}),
      },
    });
    if (s.invoiceId) {
      const inv = await ctx.tx.invoice.findUnique({ where: { id: s.invoiceId } });
      if (inv && inv.status !== 'VOID') {
        const newPaid = n(inv.paidCents) + bookRelease;
        await ctx.tx.invoice.update({
          where: { id: inv.id },
          data: {
            paidCents: newPaid,
            status: newPaid >= n(inv.totalCents) ? 'PAID' : newPaid > 0 ? 'PARTIAL' : inv.status,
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
        amountCents: bookRelease,
        fcCents: fcAmount,
        isDemo: ctx.isDemo,
      },
    });
    allocations.push({ saleId: s.id, invoiceId: s.invoiceId ?? undefined, amountCents: bookRelease, fcAmountCents: fcAmount ?? undefined });
    remainingMvr -= cashPortionMvr;
    if (fcAmount != null) remainingFc -= fcAmount;
  };

  // pass 1 — USD-denominated sales, settled by USD amount when the payment is USD
  if (remainingFc > 0) {
    for (const s of open) {
      if (remainingFc <= 0) break;
      if (s.currency !== 'USD' || s.fxRateBp == null) continue;
      const fcOpen = n(s.fcOnCreditCents) - n(s.fcAllocatedCents);
      if (fcOpen <= 0) continue;
      const takeFc = Math.min(fcOpen, remainingFc);
      const bookRelease = Number(fxToBase(takeFc, s.fxRateBp));
      const cashPortion = args.fcPaidCents != null ? Number(fxToBase(takeFc, rateNow)) : bookRelease;
      fxDelta += cashPortion - bookRelease;
      await applyToSale(s, bookRelease, takeFc, cashPortion);
    }
  }

  // pass 2 — every remaining open credit sale, settled by MVR book value
  for (const s of open) {
    if (remainingMvr <= 0) break;
    if (s.currency === 'USD' && s.fxRateBp != null && remainingFc > 0) {
      // a USD payment still has USD left but this USD sale is exhausted above
      const fcOpen = n(s.fcOnCreditCents) - n(s.fcAllocatedCents);
      if (fcOpen > 0) continue; // handled (or skipped) in pass 1
    }
    const openAmt = n(s.onCreditCents) - n(s.allocatedCents);
    if (openAmt <= 0) continue;
    const take = Math.min(openAmt, remainingMvr);
    // for a USD sale settled with MVR money, reduce the USD outstanding by the
    // MVR book release converted back at the sale's booking rate
    let fcTake: number | null = null;
    if (s.currency === 'USD' && s.fxRateBp != null) {
      fcTake = Math.round((take * 10000) / s.fxRateBp);
    }
    await applyToSale(s, take, fcTake, take);
  }

  return {
    allocations,
    unallocatedCents: Math.max(remainingMvr, 0),
    fxDeltaCents: fxDelta,
  };
}

/** undo allocations of a payment (used by reversal) */
export async function deallocatePayment(ctx: PostCtx, paymentTxId: string): Promise<void> {
  const rows = await ctx.tx.allocation.findMany({ where: { paymentTxId, kind: 'AR' } });
  for (const r of rows) {
    if (r.saleId) {
      const s = await ctx.tx.sale.findUnique({ where: { id: r.saleId } });
      const bookRelease = n(r.amountCents);
      await ctx.tx.sale.update({
        where: { id: r.saleId },
        data: {
          allocatedCents: { decrement: bookRelease },
          ...(r.fcCents != null && s?.currency === 'USD' ? { fcAllocatedCents: { decrement: n(r.fcCents) } } : {}),
        },
      });
    }
    if (r.invoiceId) {
      const inv = await ctx.tx.invoice.findUnique({ where: { id: r.invoiceId } });
      if (inv) {
        const newPaid = Math.max(n(inv.paidCents) - n(r.amountCents), 0);
        await ctx.tx.invoice.update({
          where: { id: inv.id },
          data: {
            paidCents: newPaid,
            status: newPaid >= n(inv.totalCents) && n(inv.totalCents) > 0 ? 'PAID' : newPaid > 0 ? 'PARTIAL' : 'ISSUED',
          },
        });
      }
    }
    await ctx.tx.allocation.delete({ where: { id: r.id } });
  }
}

// ---------- FIFO allocation: supplier payments -> open credit transactions ----------
export async function allocateSupplierPayment(
  ctx: PostCtx,
  args: {
    paymentTxId: string;
    supplierId: string;
    amountCents: number; // MVR book value of the payment
    /** when the payment itself was made in USD */
    fcPaidCents?: number | null;
    fxRateBp?: number | null;
  }
): Promise<AllocationResult> {
  // open AP = credit transactions with this supplier (they have method 'Credit')
  const open = await ctx.tx.transaction.findMany({
    where: { supplierId: args.supplierId, status: 'POSTED' },
    orderBy: { date: 'asc' },
  });
  const rateNow = args.fcPaidCents != null ? args.fxRateBp ?? 0 : 0;
  let remainingMvr = args.amountCents;
  let remainingFc = args.fcPaidCents ?? 0;
  const allocations: AllocationResult['allocations'] = [];
  let fxDelta = 0;

  const applyToTx = async (
    t: (typeof open)[number],
    bookRelease: number,
    fcAmount: number | null,
    cashPortionMvr: number
  ) => {
    await ctx.tx.allocation.create({
      data: {
        kind: 'AP',
        paymentTxId: args.paymentTxId,
        txId: t.id,
        amountCents: bookRelease,
        fcCents: fcAmount,
        isDemo: ctx.isDemo,
      },
    });
    allocations.push({ saleId: t.id, amountCents: bookRelease, fcAmountCents: fcAmount ?? undefined });
    remainingMvr -= cashPortionMvr;
    if (fcAmount != null) remainingFc -= fcAmount;
  };

  const openMvrOf = async (t: (typeof open)[number]) => {
    const existing = await ctx.tx.allocation.findMany({ where: { txId: t.id, kind: 'AP' } });
    const allocated = existing.reduce((s, r) => s + n(r.amountCents), 0);
    return n(t.amountCents) - allocated;
  };
  const openFcOf = async (t: (typeof open)[number]) => {
    const existing = await ctx.tx.allocation.findMany({ where: { txId: t.id, kind: 'AP' } });
    const allocated = existing.reduce((s, r) => s + n(r.fcCents), 0);
    return n(t.fcAmountCents) - allocated;
  };

  // pass 1 — USD-denominated credit purchases, settled by USD when paying USD
  if (remainingFc > 0) {
    for (const t of open) {
      if (remainingFc <= 0) break;
      if (t.method !== 'Credit' || !t.supplierId) continue;
      if (t.currency !== 'USD' || t.fxRateBp == null) continue;
      const fcOpen = await openFcOf(t);
      if (fcOpen <= 0) continue;
      const takeFc = Math.min(fcOpen, remainingFc);
      const bookRelease = Number(fxToBase(takeFc, t.fxRateBp));
      const cashPortion = args.fcPaidCents != null ? Number(fxToBase(takeFc, rateNow)) : bookRelease;
      // payable side: releasing book below the cash paid is a LOSS, so the
      // gain-signed delta is bookRelease − cashPortion
      fxDelta += bookRelease - cashPortion;
      await applyToTx(t, bookRelease, takeFc, cashPortion);
    }
  }

  // pass 2 — remaining open credit, settled by MVR book value
  for (const t of open) {
    if (remainingMvr <= 0) break;
    if (t.method !== 'Credit' || !t.supplierId) continue;
    if (t.currency === 'USD' && t.fxRateBp != null && remainingFc > 0) {
      const fcOpen = await openFcOf(t);
      if (fcOpen > 0) continue;
    }
    const openAmt = await openMvrOf(t);
    if (openAmt <= 0) continue;
    const take = Math.min(openAmt, remainingMvr);
    let fcTake: number | null = null;
    if (t.currency === 'USD' && t.fxRateBp != null) {
      fcTake = Math.round((take * 10000) / t.fxRateBp);
    }
    await applyToTx(t, take, fcTake, take);
  }

  return { allocations, unallocatedCents: Math.max(remainingMvr, 0), fxDeltaCents: fxDelta };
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
    const openP = n(r.principalCents) - n(r.paidPrincipalCents);
    const openI = n(r.interestCents) - n(r.paidInterestCents);
    const takeP = Math.min(openP, p);
    const takeI = Math.min(openI, i);
    if (takeP > 0 || takeI > 0) {
      const np = n(r.paidPrincipalCents) + takeP;
      const ni = n(r.paidInterestCents) + takeI;
      const paid = np >= n(r.principalCents) && ni >= n(r.interestCents);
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
    const takeP = Math.min(n(r.paidPrincipalCents), p);
    const takeI = Math.min(n(r.paidInterestCents), i);
    if (takeP > 0 || takeI > 0) {
      const np = n(r.paidPrincipalCents) - takeP;
      const ni = n(r.paidInterestCents) - takeI;
      await ctx.tx.loanInstallment.update({
        where: { id: r.id },
        data: {
          paidPrincipalCents: np,
          paidInterestCents: ni,
          status: np <= 0 && ni <= 0 ? 'PENDING' : np >= n(r.principalCents) && ni >= n(r.interestCents) ? 'PAID' : 'PARTIAL',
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
  const paidPrincipal = pays.reduce((s, p) => s + n(p.principalCents), 0);
  const paidInterest = pays.reduce((s, p) => s + n(p.interestCents), 0);
  const scheduledInterest = installments.reduce((s, r) => s + n(r.interestCents), 0);
  const principal = n(loan.principalCents);
  return {
    loan,
    scheduledInterestCents: scheduledInterest,
    remainingPrincipalCents: principal - paidPrincipal,
    remainingInterestCents: Math.max(scheduledInterest - paidInterest, 0),
    paidPrincipalCents: paidPrincipal,
    paidInterestCents: paidInterest,
  };
}

// ---------- transaction wrapper ----------
export interface FinalizeTxData {
  date: Date;
  type: string;
  amountCents: number; // MVR book value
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
  currency?: string;
  fcAmountCents?: number | null;
  fxRateBp?: number | null;
}

export async function finalizeTransaction(ctx: PostCtx, existingId: string | null | undefined, data: FinalizeTxData) {
  const common = {
    date: data.date,
    type: data.type,
    amountCents: data.amountCents,
    currency: data.currency ?? 'MVR',
    fcAmountCents: data.fcAmountCents ?? null,
    fxRateBp: data.fxRateBp ?? null,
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
  data: FinalizeTxData & { payload: unknown }
) {
  const { nextRef } = await import('../refs');
  const ref = await nextRef(ctx.tx, 'TX', data.date);
  return ctx.tx.transaction.create({
    data: {
      ref,
      date: data.date,
      type: data.type,
      amountCents: data.amountCents,
      currency: data.currency ?? 'MVR',
      fcAmountCents: data.fcAmountCents ?? null,
      fxRateBp: data.fxRateBp ?? null,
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
