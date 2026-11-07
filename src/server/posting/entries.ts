import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { createPostedJournal, type LineSpec } from '../accounting/engine';
import { currencySchema, fxRateSchema, resolveRate, fxToBaseNum, fxToBase, baseToFx, rateOn } from '../accounting/fx';
import { reversePendingBankRevaluation, usdAccountPosition } from '../accounting/fxops';
import {
  bankLineFx,
  bankRef,
  createDraftTransaction,
  finalizeTransaction,
  loadAccounts,
  mustAccount,
  oneByCategory,
  type PostCtx,
  PostingError,
  type BankRef,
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
  // the bank line records what the ACCOUNT holds — never claims USD on an MVR account
  const bankFx = bankLineFx(bank!, { currency, fcCents: isUsd ? p.amountCents : null, rateBp: isUsd ? rateBp : null });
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
      { accountId: bank!.glAccountId, debit: baseCents, bankAccountId: bank!.id, memo: 'Received in ' + bank!.name, ...bankFx },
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
  // the paid-now bank line records what the ACCOUNT holds (fc only on a USD account)
  const bankFx = bank ? bankLineFx(bank, { currency, fcCents: isUsd && paidNow > 0 ? paidNowFc : null, rateBp: isUsd ? rateBp : null }) : {};
  const lines: LineSpec[] = [{ accountId: expense.id, debit: baseCents, memo: expense.name, ...fcMeta }];
  if (paidNow > 0 && bank) {
    lines.push({ accountId: bank!.glAccountId, credit: paidNow, bankAccountId: bank!.id, memo: 'Paid from ' + bank!.name, ...bankFx });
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
// amountCents is the amount leaving the FROM account, in the FROM account's
// own currency. When the two accounts hold different currencies the move is
// an explicit currency exchange (the only conversion workflow between own
// accounts): it requires a rate (form field, else the latest dated rate) and
// posts the FX difference to 4210 like any realized conversion.
export const bankOpSchema = z.object({
  date: z.coerce.date(),
  fromBankAccountId: z.string().min(1),
  toBankAccountId: z.string().min(1),
  amountCents: z.number().int().positive('Amount must be greater than zero.'),
  fxRateBp: fxRateSchema,
  description: z.string().default(''),
  externalRef: z.string().optional().nullable(),
});

export async function postBankDeposit(ctx: PostCtx, p: z.infer<typeof bankOpSchema>, existingTxId?: string) {
  const from = await bankRef(ctx, p.fromBankAccountId);
  const to = await bankRef(ctx, p.toBankAccountId);
  if (from!.id === to!.id) throw new PostingError('Source and destination accounts must differ.');
  const fr = await ctx.tx.bankAccount.findUnique({ where: { id: from!.id } });
  if (fr?.type !== 'CASH') throw new PostingError('Deposits move money FROM a cash account TO a bank account. Use transfer for bank-to-bank.');
  if (from!.currency !== to!.currency) {
    return postExchange(ctx, p, from!, to!, existingTxId, 'BANK_DEPOSIT');
  }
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
  if (from!.currency !== to!.currency) {
    return postExchange(ctx, p, from!, to!, existingTxId, 'BANK_WITHDRAWAL');
  }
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
  if (from!.currency !== to!.currency) {
    return postExchange(ctx, p, from!, to!, existingTxId, 'TRANSFER');
  }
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

// ---------- currency exchange between own accounts ----------
// A cross-currency deposit/withdrawal/transfer is an explicit exchange:
//  - USD → MVR (sell USD): releases the USD at the account's average book
//    rate (raw history — any pending revaluation is reversed first), receives
//    MVR at the exchange rate, and posts the difference to 4210 realized FX.
//    The released USD line satisfies the engine's fc/rate invariant exactly.
//  - MVR → USD (buy USD): the MVR amount converts to USD at the exchange rate;
//    both legs book the same MVR value (derived from the USD amount so the
//    entry balances exactly). Acquiring USD realizes nothing — no 4210 line.
// The rate must be given (form) or resolvable from the dated table; otherwise
// the exchange is rejected with a clear message. Reversal restores the
// original legs exactly (mirrored entry keeps the fc dimensions).
async function postExchange(
  ctx: PostCtx,
  p: z.infer<typeof bankOpSchema>,
  from: BankRef,
  to: BankRef,
  existingTxId: string | undefined,
  opType: 'TRANSFER' | 'BANK_DEPOSIT' | 'BANK_WITHDRAWAL'
) {
  const accounts = await loadAccounts(ctx);
  const fxAcc = mustAccount(accounts, '4210', 'Realized FX gain/(loss)');
  const rateBp = p.fxRateBp && p.fxRateBp > 0 ? Math.round(p.fxRateBp) : await rateOn(ctx.tx, p.date);
  if (!rateBp) {
    throw new PostingError(
      `This is a currency exchange (${from.currency} → ${to.currency}). Enter the exchange rate (MVR per 1 USD) on the form, or add one in Settings → Exchange rates.`
    );
  }
  const rateStr = (rateBp / 10000).toFixed(4);

  let lines: LineSpec[];
  let mvrAmount: number; // total MVR value of the exchange
  let description: string;

  if (from.currency === 'USD') {
    // ---- sell USD out of the USD account ----
    // reverse any pending revaluation so the exchange measures raw history
    await reversePendingBankRevaluation(ctx.tx, from.id, p.date);
    const pos = await usdAccountPosition(ctx.tx, from.id);
    if (pos.fcCents <= 0) {
      throw new PostingError(
        pos.bookCents !== 0
          ? `“${from.name}” has MVR book value but no USD amounts on its ledger — the account data needs review before it can be exchanged.`
          : `“${from.name}” holds no USD to exchange.`
      );
    }
    if (p.amountCents > pos.fcCents) {
      throw new PostingError(`Insufficient USD funds in ${from.name}: USD ${(pos.fcCents / 100).toFixed(2)} on hand, USD ${(p.amountCents / 100).toFixed(2)} requested.`);
    }
    const avgRateBp = Math.max(1, Math.round((pos.bookCents * 10000) / Math.max(pos.fcCents, 1)));
    const bookRelease = Number(fxToBase(p.amountCents, avgRateBp)); // exact fc/rate invariant
    const destMvr = fxToBaseNum(p.amountCents, rateBp);
    const realized = destMvr - bookRelease;
    lines = [
      { accountId: to.glAccountId, debit: destMvr, bankAccountId: to.id, memo: `Exchange in — sold USD @ ${rateStr}` },
      { accountId: from.glAccountId, credit: bookRelease, bankAccountId: from.id, currency: 'USD', fcCents: p.amountCents, fxRateBp: avgRateBp, memo: `Sold USD — book @ ${(avgRateBp / 10000).toFixed(4)}, market @ ${rateStr}` },
    ];
    if (realized > 0) lines.push({ accountId: fxAcc.id, credit: realized, memo: 'Realized FX gain — USD sold above book' });
    if (realized < 0) lines.push({ accountId: fxAcc.id, debit: -realized, memo: 'Realized FX loss — USD sold below book' });
    mvrAmount = destMvr;
    description =
      (p.description || `Currency exchange ${from.name} → ${to.name}`) +
      ` — sold USD ${(p.amountCents / 100).toFixed(2)} @ ${rateStr} → MVR ${(destMvr / 100).toFixed(2)} (book @ ${(avgRateBp / 10000).toFixed(4)})`;
    const je = await createPostedJournal(ctx.tx, {
      date: p.date,
      memo: description,
      sourceModule: 'BANK',
      sourceType: opType,
      lines,
      isDemo: ctx.isDemo,
    });
    return finalizeTransaction(ctx, existingTxId, {
      date: p.date,
      type: opType,
      amountCents: mvrAmount,
      currency: 'USD',
      fcAmountCents: p.amountCents,
      fxRateBp: rateBp,
      description,
      method: `${from.name} → ${to.name}`,
      bankAccountId: from.id,
      externalRef: p.externalRef ?? null,
      requiresDoc: false,
      journalEntryId: je.id,
    });
  }

  // ---- buy USD into the USD account (from is MVR) ----
  const destFc = Number(baseToFx(p.amountCents, rateBp));
  const leg = Number(fxToBase(destFc, rateBp)); // both legs book the same MVR value
  lines = [
    { accountId: to.glAccountId, debit: leg, bankAccountId: to.id, currency: 'USD', fcCents: destFc, fxRateBp: rateBp, memo: `Exchange in — bought USD @ ${rateStr}` },
    { accountId: from.glAccountId, credit: leg, bankAccountId: from.id, memo: `Bought USD — MVR ${(leg / 100).toFixed(2)} @ ${rateStr}` },
  ];
  mvrAmount = leg;
  description =
    (p.description || `Currency exchange ${from.name} → ${to.name}`) +
    ` — MVR ${(leg / 100).toFixed(2)} → USD ${(destFc / 100).toFixed(2)} @ ${rateStr}`;
  const je = await createPostedJournal(ctx.tx, {
    date: p.date,
    memo: description,
    sourceModule: 'BANK',
    sourceType: opType,
    lines,
    isDemo: ctx.isDemo,
  });
  return finalizeTransaction(ctx, existingTxId, {
    date: p.date,
    type: opType,
    amountCents: mvrAmount,
    currency: 'MVR',
    fcAmountCents: null,
    fxRateBp: rateBp,
    description,
    method: `${from.name} → ${to.name}`,
    bankAccountId: from.id,
    externalRef: p.externalRef ?? null,
    requiresDoc: false,
    journalEntryId: je.id,
  });
}

export const bankChargeSchema = z.object({
  date: z.coerce.date(),
  bankAccountId: z.string().min(1),
  amountCents: z.number().int().positive(),
  currency: currencySchema,
  fxRateBp: fxRateSchema,
  description: z.string().default(''),
  externalRef: z.string().optional().nullable(),
});

export async function postBankCharge(ctx: PostCtx, p: z.infer<typeof bankChargeSchema>, existingTxId?: string) {
  const accounts = await loadAccounts(ctx);
  const bank = await bankRef(ctx, p.bankAccountId);
  const admin = mustAccount(accounts, '5080', 'Administration');
  const fx = await resolveRate(ctx.tx, p.date, p.currency, p.fxRateBp);
  const isUsd = fx.currency === 'USD';
  const baseCents = isUsd ? fxToBaseNum(p.amountCents, fx.rateBp) : p.amountCents;
  const fcMeta = isUsd ? { currency: 'USD' as const, fcCents: p.amountCents, fxRateBp: fx.rateBp } : {};
  const bankFx = bankLineFx(bank!, { currency: fx.currency, fcCents: isUsd ? p.amountCents : null, rateBp: isUsd ? fx.rateBp : null });
  const je = await createPostedJournal(ctx.tx, {
    date: p.date,
    memo: p.description || 'Bank charge',
    sourceModule: 'BANK',
    sourceType: 'BANK_CHARGE',
    lines: [
      { accountId: admin.id, debit: baseCents, memo: 'Bank charges', ...fcMeta },
      { accountId: bank!.glAccountId, credit: baseCents, bankAccountId: bank!.id, memo: 'Charged by bank', ...bankFx },
    ],
    isDemo: ctx.isDemo,
  });
  return finalizeTransaction(ctx, existingTxId, {
    date: p.date,
    type: 'BANK_CHARGE',
    amountCents: baseCents,
    currency: fx.currency,
    fcAmountCents: isUsd ? p.amountCents : null,
    fxRateBp: isUsd ? fx.rateBp : null,
    description: (p.description || `Bank charge — ${bank!.name}`) + (isUsd ? ` (USD ${(p.amountCents / 100).toFixed(2)} @ ${(fx.rateBp / 10000).toFixed(4)})` : ''),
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
  const fx = await resolveRate(ctx.tx, p.date, p.currency, p.fxRateBp);
  const isUsd = fx.currency === 'USD';
  const baseCents = isUsd ? fxToBaseNum(p.amountCents, fx.rateBp) : p.amountCents;
  const fcMeta = isUsd ? { currency: 'USD' as const, fcCents: p.amountCents, fxRateBp: fx.rateBp } : {};
  const bankFx = bankLineFx(bank!, { currency: fx.currency, fcCents: isUsd ? p.amountCents : null, rateBp: isUsd ? fx.rateBp : null });
  const je = await createPostedJournal(ctx.tx, {
    date: p.date,
    memo: p.description || 'Bank interest credited',
    sourceModule: 'BANK',
    sourceType: 'BANK_INTEREST',
    lines: [
      { accountId: bank!.glAccountId, debit: baseCents, bankAccountId: bank!.id, memo: 'Interest in ' + bank!.name, ...bankFx },
      { accountId: otherIncome.id, credit: baseCents, memo: 'Interest income', ...fcMeta },
    ],
    isDemo: ctx.isDemo,
  });
  return finalizeTransaction(ctx, existingTxId, {
    date: p.date,
    type: 'BANK_INTEREST',
    amountCents: baseCents,
    currency: fx.currency,
    fcAmountCents: isUsd ? p.amountCents : null,
    fxRateBp: isUsd ? fx.rateBp : null,
    description: (p.description || `Bank interest — ${bank!.name}`) + (isUsd ? ` (USD ${(p.amountCents / 100).toFixed(2)} @ ${(fx.rateBp / 10000).toFixed(4)})` : ''),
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
