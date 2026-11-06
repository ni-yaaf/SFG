import { z } from 'zod';
import { createPostedJournal } from '../accounting/engine';
import { nextRef } from '../refs';
import {
  applyLoanPayment,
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
  principalCents: z.number().int().positive('Principal must be greater than zero.'),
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

  const schedule = buildSchedule(p.principalCents, p.interestBp, p.termMonths, p.installmentEvery, start);
  const loan = await ctx.tx.loan.create({
    data: {
      loanNo,
      direction: 'PAYABLE',
      counterparty: p.counterparty,
      principalCents: p.principalCents,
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
      { accountId: bank!.glAccountId, debit: p.principalCents, bankAccountId: bank!.id, memo: 'Loan proceeds' },
      { accountId: loanAcc.id, credit: p.principalCents, loanId: loan.id, memo: `${p.shortTerm ? 'Short' : 'Long'}-term loan — ${p.counterparty}` },
    ],
    isDemo: ctx.isDemo,
  });
  await ctx.tx.loan.update({ where: { id: loan.id }, data: { journalEntryId: je.id } });

  const tr = await finalizeTransaction(ctx, existingTxId, {
    date: p.date,
    type: 'LOAN_RECEIVED',
    amountCents: p.principalCents,
    description: `Loan received from ${p.counterparty} — MVR ${(p.principalCents / 100).toFixed(2)}${p.termMonths ? `, ${p.termMonths} months${p.interestBp ? ` at ${(p.interestBp / 100).toFixed(1)}%` : ' interest-free'}` : ' (on demand)'}`,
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
  principalCents: z.number().int().positive('Principal must be greater than zero.'),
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

  const schedule = buildSchedule(p.principalCents, p.interestBp, p.termMonths, p.installmentEvery, start);
  const loan = await ctx.tx.loan.create({
    data: {
      loanNo,
      direction: 'RECEIVABLE',
      counterparty: p.counterparty,
      customerId: p.customerId ?? null,
      principalCents: p.principalCents,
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
      { accountId: loansRcv.id, debit: p.principalCents, loanId: loan.id, memo: `Loan to ${p.counterparty}` },
      { accountId: bank!.glAccountId, credit: p.principalCents, bankAccountId: bank!.id, memo: 'Loan disbursed' },
    ],
    isDemo: ctx.isDemo,
  });
  await ctx.tx.loan.update({ where: { id: loan.id }, data: { journalEntryId: je.id } });

  const tr = await finalizeTransaction(ctx, existingTxId, {
    date: p.date,
    type: 'LOAN_ISSUED',
    amountCents: p.principalCents,
    description: `Loan issued to ${p.counterparty} — MVR ${(p.principalCents / 100).toFixed(2)}${p.termMonths ? `, ${p.termMonths} months${p.interestBp ? ` at ${(p.interestBp / 100).toFixed(1)}%` : ' interest-free'}` : ' (on demand)'}`,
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
  principalCents: z.number().int().min(0).default(0),
  interestCents: z.number().int().min(0).default(0),
  bankAccountId: z.string().min(1, 'Select the account used.'),
  reference: z.string().default(''),
  notes: z.string().default(''),
});

export async function postLoanRepayment(ctx: PostCtx, p: z.infer<typeof loanRepaymentSchema>, existingTxId?: string) {
  const accounts = await loadAccounts(ctx);
  if (p.principalCents <= 0 && p.interestCents <= 0) throw new PostingError('Enter the principal and/or interest amount.');
  const bal = await loanBalance(ctx, p.loanId);
  if (bal.loan.status !== 'ACTIVE') throw new PostingError(`This loan is ${bal.loan.status.toLowerCase()}.`);
  if (p.principalCents > bal.remainingPrincipalCents) {
    throw new PostingError(`Principal portion exceeds the outstanding principal (MVR ${(bal.remainingPrincipalCents / 100).toFixed(2)}).`);
  }
  if (p.interestCents > bal.remainingInterestCents + 100) {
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

  const lines: Parameters<typeof createPostedJournal>[1]['lines'] = [];
  if (isPayable) {
    if (p.principalCents > 0) lines.push({ accountId: loanAccountId, debit: p.principalCents, loanId: p.loanId, memo: 'Principal repayment' });
    if (p.interestCents > 0) lines.push({ accountId: interestExp.id, debit: p.interestCents, memo: 'Interest' });
    lines.push({ accountId: bank!.glAccountId, credit: p.principalCents + p.interestCents, bankAccountId: bank!.id, memo: 'Paid from ' + bank!.name });
  } else {
    lines.push({ accountId: bank!.glAccountId, debit: p.principalCents + p.interestCents, bankAccountId: bank!.id, memo: 'Received in ' + bank!.name });
    if (p.principalCents > 0) lines.push({ accountId: loanAccountId, credit: p.principalCents, loanId: p.loanId, memo: 'Principal received back' });
    if (p.interestCents > 0) lines.push({ accountId: otherIncome.id, credit: p.interestCents, memo: 'Interest income' });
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
    amountCents: p.principalCents + p.interestCents,
    description: `Loan repayment — ${bal.loan.loanNo} (${bal.loan.counterparty}): principal MVR ${(p.principalCents / 100).toFixed(2)}, interest MVR ${(p.interestCents / 100).toFixed(2)}`,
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
      principalCents: p.principalCents,
      interestCents: p.interestCents,
      method: bank!.name,
      bankAccountId: bank!.id,
      reference: p.reference,
      transactionId: tr.id,
      journalEntryId: je.id,
      isDemo: ctx.isDemo,
    },
  });
  await applyLoanPayment(ctx, { loanId: p.loanId, principalCents: p.principalCents, interestCents: p.interestCents });

  const remainingAfter = bal.remainingPrincipalCents - p.principalCents;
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
