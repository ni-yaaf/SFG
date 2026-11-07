import { db } from '@/lib/db';
import type { Prisma } from '@prisma/client';
import { PostingError } from './core';
import { n } from '@/lib/bigmoney';

// SFG — recurring transactions.
// Due occurrences generate DRAFT transactions for administrator review by
// default. autoPost must be explicitly enabled per rule and still posts
// through the normal posting services (identical accounting).
// Duplicate generation is prevented by RecurringRun records.

export interface RecurringRunResult {
  generated: { name: string; txRef: string; date: string; amountCents: number; posted: boolean }[];
  skippedVariable: { name: string; nextRun: string }[];
  errors: { name: string; error: string }[];
}

export function advanceNext(date: Date, frequency: string, interval: number, dayOfMonth?: number | null): Date {
  const d = new Date(date);
  switch (frequency) {
    case 'DAILY':
      d.setDate(d.getDate() + Math.max(interval, 1));
      return d;
    case 'WEEKLY':
      d.setDate(d.getDate() + 7 * Math.max(interval, 1));
      return d;
    case 'MONTHLY':
    case 'QUARTERLY':
    case 'ANNUAL': {
      const months = frequency === 'MONTHLY' ? 1 : frequency === 'QUARTERLY' ? 3 : 12;
      // compute the target month FIRST (no Date mutation — avoids Jan 31 + 1mo = Mar 3 overflow)
      let targetMonthIdx = d.getMonth() + months * Math.max(interval, 1);
      const targetYear = d.getFullYear() + Math.floor(targetMonthIdx / 12);
      targetMonthIdx = ((targetMonthIdx % 12) + 12) % 12;
      const lastDay = new Date(targetYear, targetMonthIdx + 1, 0).getDate();
      const day = Math.min(dayOfMonth ?? d.getDate(), lastDay);
      return new Date(targetYear, targetMonthIdx, day);
    }
    case 'CUSTOM':
    default:
      d.setDate(d.getDate() + Math.max(interval, 1));
      return d;
  }
}

/** Generate due occurrences up to a date. Optionally restrict to a single rule. */
export async function runDueRecurring(
  actor: string,
  isDemo = false,
  uptoDate: Date = new Date(),
  onlyRuleId?: string
): Promise<RecurringRunResult> {
  const out: RecurringRunResult = { generated: [], skippedVariable: [], errors: [] };
  const rules = await db.recurringTx.findMany({
    where: {
      isActive: true,
      nextRun: { lte: uptoDate },
      ...(onlyRuleId ? { id: onlyRuleId } : {}),
      isDemo,
    },
    orderBy: { nextRun: 'asc' },
  });
  for (const rule of rules) {
    // due occurrences for this rule until uptoDate (cap at 12 to avoid runaway)
    let cursor = new Date(rule.nextRun);
    let guard = 0;
    while (cursor <= uptoDate && guard < 12) {
      guard++;
      const occurrenceDate = new Date(cursor);
      // skip if the rule ended before this occurrence
      if (rule.endDate && occurrenceDate > rule.endDate) break;
      // dedupe
      const existingRun = await db.recurringRun.findFirst({
        where: { recurringId: rule.id, date: occurrenceDate },
      });
      const existingDraft = existingRun
        ? await db.transaction.findUnique({ where: { id: existingRun.transactionId ?? '' } })
        : null;
      if (!existingRun) {
        if (rule.amountMode === 'VARIABLE' || rule.amountCents == null) {
          out.skippedVariable.push({ name: rule.name, nextRun: occurrenceDate.toISOString().slice(0, 10) });
          break; // needs manual amount; stop advancing until the admin records it
        }
        try {
          const { submitEntry } = await import('./dispatch');
          const amt = rule.amountCents == null ? 0 : n(rule.amountCents);
          const res = await submitEntry(rule.entryType as never, {
            date: occurrenceDate,
            amountCents: amt,
            bankAccountId: rule.bankAccountId,
            expenseAccountId: rule.entryType === 'EXPENSE' ? rule.category ?? undefined : undefined,
            incomeAccountId: rule.entryType === 'INCOME' ? rule.category ?? undefined : undefined,
            loanId: rule.entryType === 'LOAN_REPAYMENT' ? rule.loanId ?? undefined : undefined,
            principalCents: rule.entryType === 'LOAN_REPAYMENT' ? amt : undefined,
            description: `[Recurring] ${rule.name}`,
            divisionId: rule.divisionId ?? undefined,
            divisionScope: rule.divisionScope ?? undefined,
            recurringId: rule.id,
          } as never, {
            actor,
            isDemo,
            draft: !rule.autoPost,
          });
          await db.recurringRun.create({
            data: {
              recurringId: rule.id,
              date: occurrenceDate,
              amountCents: rule.amountCents == null ? 0 : n(rule.amountCents),
              status: rule.autoPost ? 'POSTED' : 'DRAFT',
              transactionId: res.transactionId,
              isDemo,
            },
          });
          out.generated.push({
            name: rule.name,
            txRef: res.ref,
            date: occurrenceDate.toISOString().slice(0, 10),
            amountCents: rule.amountCents == null ? 0 : n(rule.amountCents),
            posted: rule.autoPost,
          });
        } catch (e) {
          out.errors.push({ name: rule.name, error: e instanceof Error ? e.message : String(e) });
          break;
        }
      } else if (existingDraft && existingDraft.status === 'DRAFT') {
        // already generated & still pending review; do not regenerate
        break;
      }
      cursor = advanceNext(cursor, rule.frequency, rule.interval, rule.dayOfMonth);
      await db.recurringTx.update({ where: { id: rule.id }, data: { nextRun: cursor, lastRun: occurrenceDate } });
    }
  }
  return out;
}

/** Loans helper used by the reminders module: next unpaid installments */
export async function upcomingInstallments(withinDays: number) {
  const horizon = new Date();
  horizon.setDate(horizon.getDate() + withinDays);
  const rows = await db.loanInstallment.findMany({
    where: {
      status: { in: ['PENDING', 'PARTIAL', 'OVERDUE'] },
    },
    orderBy: { dueDate: 'asc' },
  });
  return rows.filter((r) => r.dueDate <= horizon);
}

export type { Prisma };
