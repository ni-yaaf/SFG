import { NextRequest } from 'next/server';
import { guard, ok, ApiError } from '@/server/api';
import { db } from '@/lib/db';
import { submitEntry } from '@/server/posting/dispatch';

// GET /api/loans/[id] — schedule, payments, live balance
export const GET = guard(async (_req: NextRequest, { params }) => {
  const { id } = await params;
  const loan = await db.loan.findUnique({ where: { id } });
  if (!loan) throw new ApiError('Loan not found.', 404);
  const installments = await db.loanInstallment.findMany({ where: { loanId: id }, orderBy: { seq: 'asc' } });
  const payments = await db.loanPayment.findMany({ where: { loanId: id }, orderBy: { date: 'asc' } });
  const paidPrincipal = payments.reduce((s, p) => s + p.principalCents, 0);
  const paidInterest = payments.reduce((s, p) => s + p.interestCents, 0);
  return ok({
    loan,
    installments: installments.map((i) => ({
      ...i,
      open: i.principalCents - i.paidPrincipalCents + (i.interestCents - i.paidInterestCents),
    })),
    payments,
    balance: {
      remainingPrincipalCents: loan.principalCents - paidPrincipal,
      remainingInterestCents: Math.max(installments.reduce((s, i) => s + i.interestCents, 0) - paidInterest, 0),
      paidPrincipalCents: paidPrincipal,
      paidInterestCents: paidInterest,
    },
  });
});

// POST /api/loans/[id] — record a repayment
export const POST = guard(async (req: NextRequest, { params, session }) => {
  const { id } = await params;
  const body = await req.json().catch(() => null);
  try {
    const res = await submitEntry(
      'LOAN_REPAYMENT',
      { ...(body?.payload ?? {}), loanId: id },
      { actor: session?.user?.email ?? session?.email ?? 'admin' }
    );
    return ok(res, 201);
  } catch (e) {
    throw new ApiError(e instanceof Error ? e.message : 'Repayment failed.', 400);
  }
});
