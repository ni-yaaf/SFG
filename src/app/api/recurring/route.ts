import { NextRequest } from 'next/server';
import { guard, ok, ApiError } from '@/server/api';
import { db } from '@/lib/db';
import { advanceNext, runDueRecurring } from '@/server/posting/recurring';

// GET /api/recurring — rules + runs + pending drafts
export const GET = guard(async () => {
  const rules = await db.recurringTx.findMany({ orderBy: { nextRun: 'asc' } });
  const runs = await db.recurringRun.findMany({ orderBy: { date: 'desc' }, take: 200 });
  const txIds = runs.map((r) => r.transactionId).filter(Boolean) as string[];
  const txs = txIds.length ? await db.transaction.findMany({ where: { id: { in: txIds } } }) : [];
  const txById = new Map(txs.map((t) => [t.id, t]));
  const accounts = await db.account.findMany();
  const accByKey = new Map<string, (typeof accounts)[number]>();
  for (const a of accounts) {
    accByKey.set(a.id, a);
    accByKey.set(a.code, a);
  }
  const banks = await db.bankAccount.findMany();
  const bankById = new Map(banks.map((b) => [b.id, b]));
  return ok({
    rows: rules.map((r) => ({
      ...r,
      accountName: r.category ? accByKey.get(r.category)?.name ?? r.category : r.loanId ? 'Loan installment' : '—',
      bankName: bankById.get(r.bankAccountId)?.name ?? '—',
      nextOccurrence: advanceNext(r.nextRun, r.frequency, r.interval, r.dayOfMonth),
    })),
    runs: runs.map((r) => {
      const t = r.transactionId ? txById.get(r.transactionId) : undefined;
      return { ...r, txRef: t?.ref ?? null, txStatus: t?.status ?? null, description: t?.description ?? '' };
    }),
  });
});

// POST /api/recurring — create a rule, or run due occurrences
export const POST = guard(async (req: NextRequest, { session }) => {
  const body = await req.json().catch(() => null);
  const actor = session?.user?.email ?? session?.email ?? 'admin';

  if (body?.action === 'run') {
    const res = await runDueRecurring(actor, false);
    return ok(res);
  }

  if (body?.action === 'runRule') {
    const id = String(body?.id ?? '');
    const rule = await db.recurringTx.findUnique({ where: { id } });
    if (!rule) throw new ApiError('Rule not found.', 404);
    const res = await runDueRecurring(actor, rule.isDemo, new Date(), id);
    return ok(res);
  }

  const name = String(body?.name ?? '').trim();
  const entryType = String(body?.entryType ?? 'EXPENSE');
  if (!name) throw new ApiError('A name is required.');
  if (!['EXPENSE', 'INCOME', 'LOAN_REPAYMENT'].includes(entryType)) throw new ApiError('entryType must be EXPENSE, INCOME or LOAN_REPAYMENT.');
  const frequency = ['DAILY', 'WEEKLY', 'MONTHLY', 'QUARTERLY', 'ANNUAL', 'CUSTOM'].includes(body?.frequency) ? body.frequency : 'MONTHLY';
  const interval = Math.max(1, parseInt(String(body?.interval ?? 1), 10) || 1);
  const startDate = new Date(body?.startDate ?? new Date());
  const amountMode = body?.amountMode === 'VARIABLE' ? 'VARIABLE' : 'FIXED';
  const amountCents = amountMode === 'FIXED' ? Math.max(0, Math.round(Number(body?.amountCents ?? 0))) : null;
  if (amountMode === 'FIXED' && !amountCents) throw new ApiError('A fixed amount is required (or choose "ask me each time").');
  const dayOfMonth = body?.dayOfMonth ? Math.min(28, Math.max(1, parseInt(String(body.dayOfMonth), 10))) : null;
  const nextRun = new Date(startDate);
  if (dayOfMonth && frequency !== 'DAILY' && frequency !== 'WEEKLY' && frequency !== 'CUSTOM') {
    const lastDay = new Date(nextRun.getFullYear(), nextRun.getMonth() + 1, 0).getDate();
    nextRun.setDate(Math.min(dayOfMonth, lastDay));
  }
  const rule = await db.recurringTx.create({
    data: {
      name,
      entryType,
      frequency,
      interval,
      dayOfMonth,
      startDate,
      nextRun,
      amountMode,
      amountCents,
      category: body?.category ?? null,
      bankAccountId: String(body?.bankAccountId ?? ''),
      loanId: body?.loanId ?? null,
      divisionId: body?.divisionId ?? null,
      divisionScope: ['DIVISION', 'SHARED', 'HEAD_OFFICE'].includes(body?.divisionScope) ? body.divisionScope : body?.divisionId ? 'DIVISION' : 'HEAD_OFFICE',
      autoPost: body?.autoPost === true,
      description: String(body?.description ?? ''),
    },
  });
  return ok(rule, 201);
});

// PATCH /api/recurring — pause/resume/enable-autoPost
export const PATCH = guard(async (req: NextRequest) => {
  const body = await req.json().catch(() => null);
  const id = String(body?.id ?? '');
  const rule = await db.recurringTx.findUnique({ where: { id } });
  if (!rule) throw new ApiError('Rule not found.', 404);
  const data: Record<string, unknown> = {};
  if (body?.isActive !== undefined) data.isActive = !!body.isActive;
  if (body?.autoPost !== undefined) {
    if (body.autoPost && !rule.autoPost) {
      // enabling auto-post is an explicit, audited action
      data.autoPost = true;
      data.description = (rule.description ? rule.description + ' ' : '') + '[auto-post explicitly enabled]';
    } else if (!body.autoPost) data.autoPost = false;
  }
  if (body?.nextRun) data.nextRun = new Date(body.nextRun);
  const updated = await db.recurringTx.update({ where: { id }, data });
  return ok(updated);
});

// DELETE /api/recurring?id=
export const DELETE = guard(async (req: NextRequest) => {
  const id = new URL(req.url).searchParams.get('id');
  if (!id) throw new ApiError('id is required.');
  const runs = await db.recurringRun.findMany({ where: { recurringId: id } });
  for (const r of runs) {
    if (r.transactionId) {
      const t = await db.transaction.findUnique({ where: { id: r.transactionId } });
      if (t && t.status === 'DRAFT') await db.transaction.delete({ where: { id: t.id } });
    }
  }
  await db.recurringRun.deleteMany({ where: { recurringId: id } });
  await db.recurringTx.delete({ where: { id } });
  return ok({ deleted: true });
});
