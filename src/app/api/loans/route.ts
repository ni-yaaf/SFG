import { NextRequest } from 'next/server';
import { guard, ok, ApiError } from '@/server/api';
import { db } from '@/lib/db';
import { submitEntry } from '@/server/posting/dispatch';
import { getLoanBalances } from '@/server/reports/ledger';
import { n } from '@/lib/bigmoney';

// GET /api/loans — both directions with live balances and schedules
export const GET = guard(async () => {
  const rows = await getLoanBalances();
  return ok({
    rows: rows.map((l) => ({
      ...l,
      progressPct: l.principalCents > 0 ? Math.round((l.paidPrincipalCents / l.principalCents) * 100) : 0,
    })),
    totals: {
      payableOutstanding: rows.filter((l) => l.direction === 'PAYABLE').reduce((s, l) => s + Math.max(l.remainingPrincipalCents, 0), 0),
      receivableOutstanding: rows.filter((l) => l.direction === 'RECEIVABLE').reduce((s, l) => s + Math.max(l.remainingPrincipalCents, 0), 0),
      payableInterestDue: rows.filter((l) => l.direction === 'PAYABLE').reduce((s, l) => s + l.remainingInterestCents, 0),
    },
  });
});

// POST /api/loans — LOAN_RECEIVED | LOAN_ISSUED through the posting engine
export const POST = guard(async (req: NextRequest, { session }) => {
  const body = await req.json().catch(() => null);
  const type = String(body?.type ?? '');
  if (!['LOAN_RECEIVED', 'LOAN_ISSUED'].includes(type)) throw new ApiError('type must be LOAN_RECEIVED or LOAN_ISSUED.');
  try {
    const res = await submitEntry(type, body?.payload, {
      actor: session?.user?.email ?? session?.email ?? 'admin',
      draft: body?.draft === true,
    });
    return ok(res, 201);
  } catch (e) {
    throw new ApiError(e instanceof Error ? e.message : 'Loan failed.', 400);
  }
});
