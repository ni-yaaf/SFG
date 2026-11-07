import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { createPostedJournal, type LineSpec } from '../accounting/engine';
import { currencySchema, fxRateSchema, resolveRate, fxToBaseNum } from '../accounting/fx';
import {
  bankRef,
  createDraftTransaction,
  finalizeTransaction,
  loadAccounts,
  mustAccount,
  oneByCategory,
  type PostCtx,
  PostingError,
} from './core';

// SFG — simple monetary entries: other income, expenses, bank operations,
// capital contributions & owner's drawings. Each service posts one balanced
// journal entry and one Transaction record inside the caller's $transaction.

export const incomeSchema = z.object({
  date: z.coerce.date(),
  bankAccountId: z.string().min(1, 'Select where the money was received.'),
  amountCents: z.number().int().positive('Amount must be greater than zero.'), // in `currency`
  currency: currencySchema,
  fxRateBp: fxRateSchema,
  incomeAccountId: z.string().optional(),
  description: z.string().default(''),
  externalRef: z.string().optional().nullable(),
  divisionId: z.string().optional().nullable(),
  divisionScope: z.string().optional().nullable(),
});

export async function postIncome(ctx: PostCtx, p: z.infer<typeof incomeSchema>, existingTxId?: string) {
  const accounts = await loadAccounts(ctx);
  const bank = await bankRef(ctx, p.bankAccountId);
  const fx = await resolveRate(ctx.tx, p.date, p.currency, p.fxRateBp);
  const currency = fx.currency;
  const isUsd = fx.currency === 'USD';
  const rateBp = isUsd ? fx.rateBp : 0;
  const baseCents = isUsd ? fxToBaseNum(p.amountCents, fx.rateBp) : p.amountCents;
  const fcCents = isUsd ? p.amountCents : null;
  const fcMeta = isUsd ? { currency: 'USD' as const, fcCents: p.amountCents, fxRateBp: fx.rateBp } : {};
  const income =
    p.incomeAccountId && accounts.byCode[p.incomeAccountId]
      ? accounts.byCode[p.incomeAccountId]
      : mustAccount(accounts, '4100', 'Other operating revenue');
  const memo = p.description || 'Other income';
  const je = await createPostedJournal(ctx.tx, {
    date: p.date,
    memo,
    divisionId: p.divisionId ?? null,
    divisionScope: p.divisionScope ?? (p.divisionId ? 'DIVISION' : 'HEAD_OFFICE'),
    sourceModule: 'DAILY_ENTRY',
    sourceType: 'INCOME',
    lines: [
      { accountId: bank!.glAccountId, debit: baseCents, bankAccountId: bank!.id, memo: 'Received in ' + bank!.name, ...fcMeta },
      { accountId: income.id, credit: baseCents, memo: income.name, ...fcMeta },
    ],
    isDemo: ctx.isDemo,
  });
  return finalizeTransaction(ctx, existingTxId, {
    date: p.date,
    type: 'INCOME',
    amountCents: baseCents,
    currency,
    fcAmountCents: fcCents,
    fxRateBp: isUsd ? rateBp : null,
    description: memo + (income.code !== '4100' ? ` (${income.name})` : '') + (isUsd ? ` (USD ${(fcCents! / 100).toFixed(2)} @ ${(rateBp / 10000).toFixed(4)})` : ''),
    method: bank!.name,
    bankAccountId: bank!.id,
    divisionId: p.divisionId ?? null,
    divisionScope: p.divisionScope ?? undefined,
    category: income.id,
    externalRef: p.externalRef ?? null,
    requiresDoc: false,
    journalEntryId: je.id,
  });
}

export const expenseSchema = z.object({
  date: z.coerce.date(),
  amountCents: z.number().int().positive('Amount must be greater than zero.'), // in `currency`
  currency: currencySchema,
  fxRateBp: fxRateSchema,
  expenseAccountId: z.string().min(1, 'Choose an expense category.'),
  bankAccountId: z.string().optional().nullable(),
  supplierId: z.string().optional().nullable(),
  paidNowCents: z.number().int().min(0).optional(), // in `currency`
  description: z.string().default(''),
  externalRef: z.string().optional().nullable(),
  divisionId: z.string().optional().nullable(),
  divisionScope: z.string().optional().nullable(),
});

export async function postExpense(ctx: PostCtx, p: z.infer<typeof expenseSchema>, existingTxId?: string) {
  const accounts = await loadAccounts(ctx);
  const expense = accounts.byCode[p.expenseAccountId] ?? accounts.byCategory['EXPENSE']?.find((a) => a.id === p.expenseAccountId);
  if (!expense || expense.type !== 'EXPENSE') throw new PostingError('Choose a valid expense category.');
  const fx = await resolveRate(ctx.tx, p.date, p.currency, p.fxRateBp);
  const currency = fx.currency;
  const isUsd = fx.currency === 'USD';
  const rateBp = isUsd ? fx.rateBp : 0;
  const baseCents = isUsd ? fxToBaseNum(p.amountCents, fx.rateBp) : p.amountCents;
  const fcCents = isUsd ? p.amountCents : null;
  const fcMeta = isUsd ? { currency: 'USD' as const, fcCents: p.amountCents, fxRateBp: fx.rateBp } : {};
  const paidNowFc = !p.bankAccountId ? 0 : Math.min(p.paidNowCents ?? p.amountCents, p.amountCents);
  const onCredit = !p.bankAccountId;
  const paidNow = currency === 'USD' ? fxToBaseNum(paidNowFc, fx.rateBp) : paidNowFc;
  const creditPart = baseCents - paidNow;
  if (!onCredit && paidNow < baseCents && !p.supplierId) {
    throw new PostingError('A part-payment on credit needs a supplier for the outstanding balance.');
  }
  if (onCredit && !p.supplierId) throw new PostingError('Record on credit requires a supplier.');
  const bank = await bankRef(ctx, p.bankAccountId, !onCredit);
  const ap = oneByCategory(accounts, 'AP', 'Accounts payable');
  const lines: LineSpec[] = [{ accountId: expense.id, debit: baseCents, memo: expense.name, ...fcMeta }];
  if (paidNow > 0 && bank) {
    lines.push({ accountId: bank!.glAccountId, credit: paidNow, bankAccountId: bank!.id, memo: 'Paid from ' + bank!.name, ...fcMeta });
  }
  if (creditPart > 0) {
    lines.push({
      accountId: ap.id,
      credit: creditPart,
      partyType: 'SUPPLIER',
      partyId: p.supplierId!,
      memo: 'On credit',
      ...fcMeta,
    });
  }
  const memo = p.description || expense.name;
  const je = await createPostedJournal(ctx.tx, {
    date: p.date,
    memo,
    divisionId: p.divisionId ?? null,
    divisionScope: p.divisionScope ?? (p.divisionId ? 'DIVISION' : 'HEAD_OFFICE'),
    sourceModule: 'DAILY_ENTRY',
    sourceType: 'EXPENSE',
    lines,
    isDemo: ctx.isDemo,
  });
  const method = onCredit ? 'Credit' : bank!.name + (creditPart > 0 ? ' + credit' : '');
  return finalizeTransaction(ctx, existingTxId, {
    date: p.date,
    type: 'EXPENSE',
    amountCents: baseCents,
    currency,
    fcAmountCents: fcCents,
    fxRateBp: isUsd ? rateBp : null,
    description: memo + (isUsd ? ` (USD ${(fcCents! / 100).toFixed(2)} @ ${(rateBp / 10000).toFixed(4)})` : ''),
    method,
    bankAccountId: bank?.id ?? null,
    divisionId: p.divisionId ?? null,
    divisionScope: p.divisionScope ?? undefined,
    category: expense.id,
    supplierId: p.supplierId ?? null,
    externalRef: p.externalRef ?? null,
    requiresDoc: true,
    journalEntryId: je.id,
  });
}

// ---------- bank operations ----------
export const bankOpSchema = z.object({
  date: z.coerce.date(),
  fromBankAccountId: z.string().min(1),
  toBankAccountId: z.string().min(1),
  amountCents: z.number().int().positive('Amount must be greater than zero.'),
  description: z.string().default(''),
  externalRef: z.string().optional().nullable(),
});

export async function postBankDeposit(ctx: PostCtx, p: z.infer<typeof bankOpSchema>, existingTxId?: string) {
  const from = await bankRef(ctx, p.fromBankAccountId);
  const to = await bankRef(ctx, p.toBankAccountId);
  if (from!.id === to!.id) throw new PostingError('Source and destination accounts must differ.');
  const fr = await ctx.tx.bankAccount.findUnique({ where: { id: from!.id } });
  if (fr?.type !== 'CASH') throw new PostingError('Deposits move money FROM a cash account TO a bank account. Use transfer for bank-to-bank.');
  const je = await createPostedJournal(ctx.tx, {
    date: p.date,
    memo: p.description || `Cash deposit to ${to!.name}`,
    sourceModule: 'BANK',
    sourceType: 'BANK_DEPOSIT',
    lines: [
      { accountId: to!.glAccountId, debit: p.amountCents, bankAccountId: to!.id, memo: 'Deposit to ' + to!.name },
      { accountId: from!.glAccountId, credit: p.amountCents, bankAccountId: from!.id, memo: 'From cash ' + from!.name },
    ],
    isDemo: ctx.isDemo,
  });
  return finalizeTransaction(ctx, existingTxId, {
    date: p.date,
    type: 'BANK_DEPOSIT',
    amountCents: p.amountCents,
    description: p.description || `Cash deposit to ${to!.name}`,
    method: to!.name,
    bankAccountId: to!.id,
    requiresDoc: false,
    journalEntryId: je.id,
  });
}

export async function postBankWithdrawal(ctx: PostCtx, p: z.infer<typeof bankOpSchema>, existingTxId?: string) {
  const from = await bankRef(ctx, p.fromBankAccountId);
  const to = await bankRef(ctx, p.toBankAccountId);
  if (from!.id === to!.id) throw new PostingError('Source and destination accounts must differ.');
  const fb = await ctx.tx.bankAccount.findUnique({ where: { id: from!.id } });
  if (fb?.type !== 'BANK') throw new PostingError('Withdrawals move money FROM a bank account TO cash. Use transfer for bank-to-bank.');
  const je = await createPostedJournal(ctx.tx, {
    date: p.date,
    memo: p.description || `Cash withdrawal from ${from!.name}`,
    sourceModule: 'BANK',
    sourceType: 'BANK_WITHDRAWAL',
    lines: [
      { accountId: to!.glAccountId, debit: p.amountCents, bankAccountId: to!.id, memo: 'To cash ' + to!.name },
      { accountId: from!.glAccountId, credit: p.amountCents, bankAccountId: from!.id, memo: 'Withdrawal from ' + from!.name },
    ],
    isDemo: ctx.isDemo,
  });
  return finalizeTransaction(ctx, existingTxId, {
    date: p.date,
    type: 'BANK_WITHDRAWAL',
    amountCents: p.amountCents,
    description: p.description || `Cash withdrawal from ${from!.name}`,
    method: from!.name,
    bankAccountId: from!.id,
    requiresDoc: false,
    journalEntryId: je.id,
  });
}

export async function postTransfer(ctx: PostCtx, p: z.infer<typeof bankOpSchema>, existingTxId?: string) {
  const from = await bankRef(ctx, p.fromBankAccountId);
  const to = await bankRef(ctx, p.toBankAccountId);
  if (from!.id === to!.id) throw new PostingError('Source and destination accounts must differ.');
  const je = await createPostedJournal(ctx.tx, {
    date: p.date,
    memo: p.description || `Transfer ${from!.name} → ${to!.name}`,
    sourceModule: 'BANK',
    sourceType: 'TRANSFER',
    lines: [
      { accountId: to!.glAccountId, debit: p.amountCents, bankAccountId: to!.id, memo: 'To ' + to!.name },
      { accountId: from!.glAccountId, credit: p.amountCents, bankAccountId: from!.id, memo: 'From ' + from!.name },
    ],
    isDemo: ctx.isDemo,
  });
  return finalizeTransaction(ctx, existingTxId, {
    date: p.date,
    type: 'TRANSFER',
    amountCents: p.amountCents,
    description: p.description || `Transfer ${from!.name} → ${to!.name}`,
    method: from!.name,
    bankAccountId: from!.id,
    requiresDoc: false,
    journalEntryId: je.id,
  });
}

export const bankChargeSchema = z.object({
  date: z.coerce.date(),
  bankAccountId: z.string().min(1),
  amountCents: z.number().int().positive(),
  description: z.string().default(''),
  externalRef: z.string().optional().nullable(),
});

export async function postBankCharge(ctx: PostCtx, p: z.infer<typeof bankChargeSchema>, existingTxId?: string) {
  const accounts = await loadAccounts(ctx);
  const bank = await bankRef(ctx, p.bankAccountId);
  const admin = mustAccount(accounts, '5080', 'Administration');
  const je = await createPostedJournal(ctx.tx, {
    date: p.date,
    memo: p.description || 'Bank charge',
    sourceModule: 'BANK',
    sourceType: 'BANK_CHARGE',
    lines: [
      { accountId: admin.id, debit: p.amountCents, memo: 'Bank charges' },
      { accountId: bank!.glAccountId, credit: p.amountCents, bankAccountId: bank!.id, memo: 'Charged by bank' },
    ],
    isDemo: ctx.isDemo,
  });
  return finalizeTransaction(ctx, existingTxId, {
    date: p.date,
    type: 'BANK_CHARGE',
    amountCents: p.amountCents,
    description: p.description || `Bank charge — ${bank!.name}`,
    method: bank!.name,
    bankAccountId: bank!.id,
    category: admin.id,
    externalRef: p.externalRef ?? null,
    requiresDoc: true,
    journalEntryId: je.id,
  });
}

export async function postBankInterest(ctx: PostCtx, p: z.infer<typeof bankChargeSchema>, existingTxId?: string) {
  const accounts = await loadAccounts(ctx);
  const bank = await bankRef(ctx, p.bankAccountId);
  const otherIncome = mustAccount(accounts, '4200', 'Other income');
  const je = await createPostedJournal(ctx.tx, {
    date: p.date,
    memo: p.description || 'Bank interest credited',
    sourceModule: 'BANK',
    sourceType: 'BANK_INTEREST',
    lines: [
      { accountId: bank!.glAccountId, debit: p.amountCents, bankAccountId: bank!.id, memo: 'Interest in ' + bank!.name },
      { accountId: otherIncome.id, credit: p.amountCents, memo: 'Interest income' },
    ],
    isDemo: ctx.isDemo,
  });
  return finalizeTransaction(ctx, existingTxId, {
    date: p.date,
    type: 'BANK_INTEREST',
    amountCents: p.amountCents,
    description: p.description || `Bank interest — ${bank!.name}`,
    method: bank!.name,
    bankAccountId: bank!.id,
    category: otherIncome.id,
    requiresDoc: false,
    journalEntryId: je.id,
  });
}

// ---------- equity ----------
export const capitalSchema = z.object({
  date: z.coerce.date(),
  bankAccountId: z.string().min(1),
  amountCents: z.number().int().positive(),
  equityAccountId: z.string().optional(),
  description: z.string().default(''),
});

export async function postCapitalContribution(ctx: PostCtx, p: z.infer<typeof capitalSchema>, existingTxId?: string) {
  const accounts = await loadAccounts(ctx);
  const bank = await bankRef(ctx, p.bankAccountId);
  const eq = p.equityAccountId && accounts.byCode[p.equityAccountId] ? accounts.byCode[p.equityAccountId] : mustAccount(accounts, '3000', "Owner's capital");
  if (eq.type !== 'EQUITY') throw new PostingError('Capital contributions must credit an equity account.');
  const je = await createPostedJournal(ctx.tx, {
    date: p.date,
    memo: p.description || "Owner's capital contribution",
    sourceModule: 'CAPITAL',
    sourceType: 'CAPITAL_CONTRIBUTION',
    lines: [
      { accountId: bank!.glAccountId, debit: p.amountCents, bankAccountId: bank!.id, memo: 'Funds in ' + bank!.name },
      { accountId: eq.id, credit: p.amountCents, memo: eq.name },
    ],
    isDemo: ctx.isDemo,
  });
  return finalizeTransaction(ctx, existingTxId, {
    date: p.date,
    type: 'CAPITAL_CONTRIBUTION',
    amountCents: p.amountCents,
    description: p.description || `Capital contribution (${eq.name})`,
    method: bank!.name,
    bankAccountId: bank!.id,
    category: eq.id,
    requiresDoc: false,
    journalEntryId: je.id,
  });
}

export async function postOwnersWithdrawal(ctx: PostCtx, p: z.infer<typeof capitalSchema>, existingTxId?: string) {
  const accounts = await loadAccounts(ctx);
  const bank = await bankRef(ctx, p.bankAccountId);
  const drawings = mustAccount(accounts, '3200', "Owner's drawings");
  const je = await createPostedJournal(ctx.tx, {
    date: p.date,
    memo: p.description || "Owner's withdrawal",
    sourceModule: 'CAPITAL',
    sourceType: 'OWNERS_WITHDRAWAL',
    lines: [
      { accountId: drawings.id, debit: p.amountCents, memo: 'Drawings' },
      { accountId: bank!.glAccountId, credit: p.amountCents, bankAccountId: bank!.id, memo: 'Paid from ' + bank!.name },
    ],
    isDemo: ctx.isDemo,
  });
  return finalizeTransaction(ctx, existingTxId, {
    date: p.date,
    type: 'OWNERS_WITHDRAWAL',
    amountCents: p.amountCents,
    description: p.description || "Owner's withdrawal",
    method: bank!.name,
    bankAccountId: bank!.id,
    category: drawings.id,
    requiresDoc: false,
    journalEntryId: je.id,
  });
}

// dummy import to keep Prisma type import used when file compiled standalone
export type _Prisma = Prisma.TransactionClient;
