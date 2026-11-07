import { z } from 'zod';
import { n } from '@/lib/bigmoney';
import { createPostedJournal } from '../accounting/engine';
import { currencySchema, fxRateSchema, resolveRate, fxToBaseNum } from '../accounting/fx';
import { nextRef } from '../refs';
import {
  applyLoanPayment,
  bankLineFx,
  bankRef,
  buildSchedule,
  finalizeTransaction,
  loadAccounts,
  loanBalance,
  mustAccount,
  type PostCtx,
  PostingError,
} from './core';

// SFG — loans. Principal and interest are ALWAYS separated:
//  - PAYABLE loan repayment: dr loan liability (principal) + dr Interest Expense / cr bank
//  - RECEIVABLE loan repayment: dr bank / cr Loans Receivable (principal) + cr Other Income (interest)
// Principal repayment is never an operating expense; interest is never principal.

export const loanReceivedSchema = z.object({
  date: z.coerce.date(),
  startDate: z.coerce.date().optional().nullable(),
  counterparty: z.string().min(1, 'Lender name is required.'),
  principalCents: z.number().int().positive('Principal must be greater than zero.'), // in `currency`
  currency: currencySchema,
  fxRateBp: fxRateSchema,
  interestBp: z.number().int().min(0).default(0),
  termMonths: z.number().int().min(0).default(0),
  installmentEvery: z.number().int().min(1).default(1),
  shortTerm: z.boolean().default(true),
  bankAccountId: z.string().min(1, 'Select the account the loan was deposited to.'),
  notes: z.string().default(''),
});

export async function postLoanReceived(ctx: PostCtx, p: z.infer<typeof loanReceivedSchema>, existingTxId?: string) {
  const accounts = await loadAccounts(ctx);
  const bank = await bankRef(ctx, p.bankAccountId);
  const loanAcc = mustAccount(accounts, p.shortTerm ? '2100' : '2110', p.shortTerm ? 'Short-term loans' : 'Long-term loans');
  const start = p.startDate ?? p.date;
  const loanNo = await nextRef(ctx.tx, 'LOAN', p.date);

  const fx = await resolveRate(ctx.tx, p.date, p.currency, p.fxRateBp);
  const isUsd = fx.currency === 'USD';
  const principal = isUsd ? fxToBaseNum(p.principalCents, fx.rateBp) : p.principalCents; // MVR book
  const fcMeta = isUsd ? { currency: 'USD' as const, fcCents: p.principalCents, fxRateBp: fx.rateBp } : {};
  // currency compatibility first — before the loan record and installments are created
  const bankFx = bankLineFx(bank!, { currency: fx.currency, fcCents: isUsd ? p.principalCents : null, rateBp: isUsd ? fx.rateBp : null });

  const schedule = buildSchedule(principal, p.interestBp, p.termMonths, p.installmentEvery, start);
  const loan = await ctx.tx.loan.create({
    data: {
      loanNo,
      direction: 'PAYABLE',
      counterparty: p.counterparty,
      principalCents: principal,
      currency: fx.currency,
      fxRateBp: isUsd ? fx.rateBp : null,
      fcPrincipalCents: isUsd ? p.principalCents : null,
      interestBp: p.interestBp,
      termMonths: p.termMonths,
      installmentEvery: p.installmentEvery,
      startDate: start,
      status: 'ACTIVE',
      notes: p.notes,
      isDemo: ctx.isDemo,
    },
  });
  for (const s of schedule) {
    await ctx.tx.loanInstallment.create({
      data: {
        loanId: loan.id,
        seq: s.seq,
        dueDate: s.dueDate,
        principalCents: s.principalCents,
        interestCents: s.interestCents,
        status: 'PENDING',
        isDemo: ctx.isDemo,
      },
    });
  }
  const je = await createPostedJournal(ctx.tx, {
    date: p.date,
    memo: `Loan received from ${p.counterparty} (${loanNo})`,
    sourceModule: 'LOANS',
    sourceType: 'LOAN_RECEIVED',
    sourceId: loan.id,
    lines: [
      // the bank line records what the ACCOUNT holds — a USD loan deposited into
      // an MVR account was converted before deposit (bank line in MVR only)
      { accountId: bank!.glAccountId, debit: principal, bankAccountId: bank!.id, memo: 'Loan proceeds', ...bankFx },
      { accountId: loanAcc.id, credit: principal, loanId: loan.id, memo: `${p.shortTerm ? 'Short' : 'Long'}-term loan — ${p.counterparty}`, ...fcMeta },
    ],
    isDemo: ctx.isDemo,
  });
  await ctx.tx.loan.update({ where: { id: loan.id }, data: { journalEntryId: je.id } });

  const tr = await finalizeTransaction(ctx, existingTxId, {
    date: p.date,
    type: 'LOAN_RECEIVED',
    amountCents: principal,
    currency: fx.currency,
    fcAmountCents: isUsd ? p.principalCents : null,
    fxRateBp: isUsd ? fx.rateBp : null,
    description: `Loan received from ${p.counterparty} — ${isUsd ? `USD ${(p.principalCents / 100).toFixed(2)} (MVR ${(principal / 100).toFixed(2)})` : `MVR ${(p.principalCents / 100).toFixed(2)}`}${p.termMonths ? `, ${p.termMonths} months${p.interestBp ? ` at ${(p.interestBp / 100).toFixed(1)}%` : ' interest-free'}` : ' (on demand)'}`,
    method: bank!.name,
    bankAccountId: bank!.id,
    loanId: loan.id,
    requiresDoc: true,
    journalEntryId: je.id,
  });
  return { transactionId: tr.id, loanNo, loanId: loan.id, installments: schedule.length };
}

export const loanIssuedSchema = z.object({
  date: z.coerce.date(),
  startDate: z.coerce.date().optional().nullable(),
  counterparty: z.string().min(1, 'Borrower name is required.'),
  customerId: z.string().optional().nullable(),
  principalCents: z.number().int().positive('Principal must be greater than zero.'), // in `currency`
  currency: currencySchema,
  fxRateBp: fxRateSchema,
  interestBp: z.number().int().min(0).default(0),
  termMonths: z.number().int().min(0).default(0),
  installmentEvery: z.number().int().min(1).default(1),
  bankAccountId: z.string().min(1, 'Select the account the money left from.'),
  notes: z.string().default(''),
});

export async function postLoanIssued(ctx: PostCtx, p: z.infer<typeof loanIssuedSchema>, existingTxId?: string) {
  const accounts = await loadAccounts(ctx);
  const bank = await bankRef(ctx, p.bankAccountId);
  const loansRcv = mustAccount(accounts, '1260', 'Loans receivable');
  const start = p.startDate ?? p.date;
  const loanNo = await nextRef(ctx.tx, 'LOAN', p.date);

  const fx = await resolveRate(ctx.tx, p.date, p.currency, p.fxRateBp);
  const isUsd = fx.currency === 'USD';
  const principal = isUsd ? fxToBaseNum(p.principalCents, fx.rateBp) : p.principalCents; // MVR book
  const fcMeta = isUsd ? { currency: 'USD' as const, fcCents: p.principalCents, fxRateBp: fx.rateBp } : {};
  // currency compatibility first — before the loan record and installments are created
  const bankFx = bankLineFx(bank!, { currency: fx.currency, fcCents: isUsd ? p.principalCents : null, rateBp: isUsd ? fx.rateBp : null });

  const schedule = buildSchedule(principal, p.interestBp, p.termMonths, p.installmentEvery, start);
  const loan = await ctx.tx.loan.create({
    data: {
      loanNo,
      direction: 'RECEIVABLE',
      counterparty: p.counterparty,
      customerId: p.customerId ?? null,
      principalCents: principal,
      currency: fx.currency,
      fxRateBp: isUsd ? fx.rateBp : null,
      fcPrincipalCents: isUsd ? p.principalCents : null,
      interestBp: p.interestBp,
      termMonths: p.termMonths,
      installmentEvery: p.installmentEvery,
      startDate: start,
      status: 'ACTIVE',
      notes: p.notes,
      isDemo: ctx.isDemo,
    },
  });
  for (const s of schedule) {
    await ctx.tx.loanInstallment.create({
      data: { loanId: loan.id, seq: s.seq, dueDate: s.dueDate, principalCents: s.principalCents, interestCents: s.interestCents, status: 'PENDING', isDemo: ctx.isDemo },
    });
  }
  const je = await createPostedJournal(ctx.tx, {
    date: p.date,
    memo: `Loan issued to ${p.counterparty} (${loanNo})`,
    sourceModule: 'LOANS',
    sourceType: 'LOAN_ISSUED',
    sourceId: loan.id,
    lines: [
      { accountId: loansRcv.id, debit: principal, loanId: loan.id, memo: `Loan to ${p.counterparty}`, ...fcMeta },
      // the bank line records what the ACCOUNT holds — a USD loan paid out from an
      // MVR account was converted before withdrawal (bank line in MVR only)
      { accountId: bank!.glAccountId, credit: principal, bankAccountId: bank!.id, memo: 'Loan disbursed', ...bankFx },
    ],
    isDemo: ctx.isDemo,
  });
  await ctx.tx.loan.update({ where: { id: loan.id }, data: { journalEntryId: je.id } });

  const tr = await finalizeTransaction(ctx, existingTxId, {
    date: p.date,
    type: 'LOAN_ISSUED',
    amountCents: principal,
    currency: fx.currency,
    fcAmountCents: isUsd ? p.principalCents : null,
    fxRateBp: isUsd ? fx.rateBp : null,
    description: `Loan issued to ${p.counterparty} — ${isUsd ? `USD ${(p.principalCents / 100).toFixed(2)} (MVR ${(principal / 100).toFixed(2)})` : `MVR ${(p.principalCents / 100).toFixed(2)}`}${p.termMonths ? `, ${p.termMonths} months${p.interestBp ? ` at ${(p.interestBp / 100).toFixed(1)}%` : ' interest-free'}` : ' (on demand)'}`,
    method: bank!.name,
    bankAccountId: bank!.id,
    loanId: loan.id,
    customerId: p.customerId ?? null,
    requiresDoc: true,
    journalEntryId: je.id,
  });
  return { transactionId: tr.id, loanNo, loanId: loan.id, installments: schedule.length };
}

export const loanRepaymentSchema = z.object({
  loanId: z.string().min(1, 'Select the loan.'),
  date: z.coerce.date(),
  principalCents: z.number().int().min(0).default(0), // in `currency`
  interestCents: z.number().int().min(0).default(0), // in `currency`
  currency: currencySchema,
  fxRateBp: fxRateSchema,
  bankAccountId: z.string().min(1, 'Select the account used.'),
  reference: z.string().default(''),
  notes: z.string().default(''),
});

export async function postLoanRepayment(ctx: PostCtx, p: z.infer<typeof loanRepaymentSchema>, existingTxId?: string) {
  const accounts = await loadAccounts(ctx);
  if (p.principalCents <= 0 && p.interestCents <= 0) throw new PostingError('Enter the principal and/or interest amount.');
  const bal = await loanBalance(ctx, p.loanId);
  if (bal.loan.status !== 'ACTIVE') throw new PostingError(`This loan is ${bal.loan.status.toLowerCase()}.`);
  const loanIsUsd = bal.loan.currency === 'USD';
  if (loanIsUsd && p.currency !== 'USD') {
    throw new PostingError('This loan was taken in USD — record the repayment in USD.');
  }
  if (!loanIsUsd && p.currency === 'USD') {
    throw new PostingError('This loan was taken in MVR — record the repayment in MVR.');
  }

  const fx = await resolveRate(ctx.tx, p.date, p.currency, p.fxRateBp);
  const isUsd = fx.currency === 'USD';
  const bookingRate = loanIsUsd ? bal.loan.fxRateBp ?? 0 : 0;

  // MVR book amounts. Principal is released at the LOAN's booking rate (that
  // is the liability's book value); interest is recognised at the payment
  // rate; the difference on the principal is realized FX.
  const principalBook = isUsd ? fxToBaseNum(p.principalCents, bookingRate) : p.principalCents;
  const interestBook = isUsd ? fxToBaseNum(p.interestCents, fx.rateBp) : p.interestCents;
  const cashBook = isUsd ? fxToBaseNum(p.principalCents + p.interestCents, fx.rateBp) : p.principalCents + p.interestCents;
  const fxDelta = cashBook - principalBook - interestBook; // realized FX on the principal portion
  const fcMeta = isUsd ? { currency: 'USD' as const, fcCents: p.principalCents + p.interestCents, fxRateBp: fx.rateBp } : {};

  if (principalBook > bal.remainingPrincipalCents + 2) {
    throw new PostingError(`Principal portion exceeds the outstanding principal (MVR ${(bal.remainingPrincipalCents / 100).toFixed(2)}).`);
  }
  if (interestBook > bal.remainingInterestCents + 100) {
    throw new PostingError(`Interest portion exceeds the outstanding interest (MVR ${(bal.remainingInterestCents / 100).toFixed(2)}).`);
  }
  const bank = await bankRef(ctx, p.bankAccountId);
  const isPayable = bal.loan.direction === 'PAYABLE';
  // resolve the loan's GL account from its original journal lines (2100/2110/1260)
  let loanAccountId: string | null = null;
  const loanJEs = await ctx.tx.journalLine.findMany({ where: { loanId: p.loanId }, orderBy: { entryId: 'asc' } });
  for (const l of loanJEs) {
    if (isPayable && l.creditCents > 0) loanAccountId = l.accountId;
    if (!isPayable && l.debitCents > 0) loanAccountId = l.accountId;
    if (loanAccountId) break;
  }
  if (!loanAccountId) {
    const fallback = mustAccount(accounts, isPayable ? '2100' : '1260', 'Loan account');
    loanAccountId = fallback.id;
  }

  const interestExp = mustAccount(accounts, '5090', 'Interest expense');
  const otherIncome = mustAccount(accounts, '4200', 'Other income');

  const fxAcc = mustAccount(accounts, '4210', 'Realized FX gain/(loss)');
  const lines: Parameters<typeof createPostedJournal>[1]['lines'] = [];
  // the bank leg records what the ACCOUNT holds — a USD repayment made from an
  // MVR account was converted before payment (bank line in MVR only)
  const bankFx = bankLineFx(bank!, { currency: fx.currency, fcCents: isUsd ? p.principalCents + p.interestCents : null, rateBp: isUsd ? fx.rateBp : null });
  if (isPayable) {
    if (principalBook > 0) lines.push({ accountId: loanAccountId, debit: principalBook, loanId: p.loanId, memo: 'Principal repayment', ...(isUsd ? { currency: 'USD', fcCents: p.principalCents, fxRateBp: bookingRate } : {}) });
    if (interestBook > 0) lines.push({ accountId: interestExp.id, debit: interestBook, memo: 'Interest', ...fcMeta });
    lines.push({ accountId: bank!.glAccountId, credit: cashBook, bankAccountId: bank!.id, memo: 'Paid from ' + bank!.name, ...bankFx });
    if (fxDelta > 0) lines.push({ accountId: fxAcc.id, credit: fxDelta, memo: 'Realized FX gain — USD loan repaid below booking rate' });
    if (fxDelta < 0) lines.push({ accountId: fxAcc.id, debit: -fxDelta, memo: 'Realized FX loss — USD loan repaid above booking rate' });
  } else {
    lines.push({ accountId: bank!.glAccountId, debit: cashBook, bankAccountId: bank!.id, memo: 'Received in ' + bank!.name, ...bankFx });
    if (principalBook > 0) lines.push({ accountId: loanAccountId, credit: principalBook, loanId: p.loanId, memo: 'Principal received back', ...(isUsd ? { currency: 'USD', fcCents: p.principalCents, fxRateBp: bookingRate } : {}) });
    if (interestBook > 0) lines.push({ accountId: otherIncome.id, credit: interestBook, memo: 'Interest income', ...fcMeta });
    if (fxDelta > 0) lines.push({ accountId: fxAcc.id, credit: fxDelta, memo: 'Realized FX gain — USD loan collected above booking rate' });
    if (fxDelta < 0) lines.push({ accountId: fxAcc.id, debit: -fxDelta, memo: 'Realized FX loss — USD loan collected below booking rate' });
  }
  const je = await createPostedJournal(ctx.tx, {
    date: p.date,
    memo: `Loan repayment — ${bal.loan.loanNo} (${bal.loan.counterparty})`,
    sourceModule: 'LOANS',
    sourceType: 'LOAN_REPAYMENT',
    sourceId: p.loanId,
    lines,
    isDemo: ctx.isDemo,
  });

  const tr = await finalizeTransaction(ctx, existingTxId, {
    date: p.date,
    type: 'LOAN_REPAYMENT',
    amountCents: cashBook,
    currency: fx.currency,
    fcAmountCents: isUsd ? p.principalCents + p.interestCents : null,
    fxRateBp: isUsd ? fx.rateBp : null,
    description: `Loan repayment — ${bal.loan.loanNo} (${bal.loan.counterparty}): principal MVR ${(principalBook / 100).toFixed(2)}, interest MVR ${(interestBook / 100).toFixed(2)}` + (isUsd ? ` (USD ${((p.principalCents + p.interestCents) / 100).toFixed(2)} @ ${(fx.rateBp / 10000).toFixed(4)})` : ''),
    method: bank!.name,
    bankAccountId: bank!.id,
    loanId: p.loanId,
    requiresDoc: false,
    journalEntryId: je.id,
  });

  await ctx.tx.loanPayment.create({
    data: {
      loanId: p.loanId,
      date: p.date,
      principalCents: principalBook,
      interestCents: interestBook,
      fcPaidCents: isUsd ? p.principalCents : null,
      method: bank!.name,
      bankAccountId: bank!.id,
      reference: p.reference,
      transactionId: tr.id,
      journalEntryId: je.id,
      isDemo: ctx.isDemo,
    },
  });
  await applyLoanPayment(ctx, { loanId: p.loanId, principalCents: principalBook, interestCents: interestBook });

  const remainingAfter = bal.remainingPrincipalCents - principalBook;
  if (remainingAfter <= 0) {
    await ctx.tx.loan.update({ where: { id: p.loanId }, data: { status: 'SETTLED' } });
  }
  return {
    transactionId: tr.id,
    loanNo: bal.loan.loanNo,
    remainingPrincipalCents: Math.max(remainingAfter, 0),
    settled: remainingAfter <= 0,
  };
}
