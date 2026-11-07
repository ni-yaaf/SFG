import { NextRequest } from 'next/server';
import { guard, ok, ApiError } from '@/server/api';
import { db } from '@/lib/db';
import { getTrialBalance, getGeneralLedger } from '@/server/reports/ledger';
import { n } from '@/lib/bigmoney';

// GET /api/accounting?view=coa|trial-balance|ledger&accountId=&from=&to=
export const GET = guard(async (req: NextRequest) => {
  const u = new URL(req.url);
  const view = u.searchParams.get('view') ?? 'coa';
  if (view === 'coa') {
    const accounts = await db.account.findMany({ where: { isActive: true }, orderBy: { code: 'asc' } });
    const entries = await db.journalEntry.findMany({ where: { status: 'POSTED' }, include: { lines: true } });
    const totals = new Map<string, { debit: number; credit: number }>();
    for (const e of entries) for (const l of e.lines) {
      const cur = totals.get(l.accountId) ?? { debit: 0, credit: 0 };
      cur.debit += n(l.debitCents);
      cur.credit += n(l.creditCents);
      totals.set(l.accountId, cur);
    }
    return ok({
      rows: accounts.map((a) => {
        const t = totals.get(a.id) ?? { debit: 0, credit: 0 };
        return {
          ...a,
          debitCents: t.debit,
          creditCents: t.credit,
          balanceCents: a.type === 'ASSET' || a.type === 'EXPENSE' ? t.debit - t.credit : t.credit - t.debit,
        };
      }),
    });
  }
  if (view === 'trial-balance') {
    const from = u.searchParams.get('from');
    const to = u.searchParams.get('to');
    const tb = await getTrialBalance({
      from: from ? new Date(from) : undefined,
      to: to ? new Date(to) : undefined,
    });
    return ok(tb);
  }
  if (view === 'ledger') {
    const accountId = u.searchParams.get('accountId');
    if (!accountId) throw new ApiError('accountId is required for the ledger view.');
    const from = u.searchParams.get('from');
    const to = u.searchParams.get('to');
    const gl = await getGeneralLedger(accountId, {
      from: from ? new Date(from) : undefined,
      to: to ? new Date(to) : undefined,
    });
    return ok(gl);
  }
  throw new ApiError('view must be coa | trial-balance | ledger.');
});
