import { NextResponse, type NextRequest } from 'next/server';
import { guard, ok, bad, ApiError } from '@/server/api';
import { listRates, addRate, getFxPosition, revalueBankAccount, revalueArAp } from '@/server/accounting/fxops';
import { parseRateToBp } from '@/server/accounting/fx';

// /api/fx — exchange-rate management + FX position + USD revaluation

// GET /api/fx?view=rates|position
export const GET = guard(async (req: NextRequest) => {
  const view = req.nextUrl.searchParams.get('view') ?? 'rates';
  if (view === 'position') {
    return ok(await getFxPosition());
  }
  return ok({ rates: await listRates() });
});

// POST /api/fx — body: { action: 'addRate' | 'revalue', ... }
export const POST = guard(async (req: NextRequest, { session }) => {
  const body = await req.json().catch(() => null);
  const actor = session?.user?.email ?? session?.email ?? 'admin';
  if (!body || typeof body !== 'object') return bad('Invalid request body.');

  if (body.action === 'addRate') {
    const date = body.date ? new Date(body.date) : new Date();
    if (Number.isNaN(date.getTime())) return bad('Invalid date.');
    const rateBp = typeof body.rateBp === 'number' ? Math.round(body.rateBp) : parseRateToBp(String(body.rate ?? ''));
    if (!rateBp) return bad('Enter the rate as MVR per 1 USD, e.g. 15.42.');
    try {
      const row = await addRate(date, rateBp);
      return ok({ rate: row });
    } catch (e) {
      return bad(e instanceof Error ? e.message : 'Could not save the rate.');
    }
  }

  if (body.action === 'revalue') {
    const bankAccountId = String(body.bankAccountId ?? '');
    if (!bankAccountId) return bad('Select the USD account to revalue.');
    try {
      const result = await revalueBankAccount(bankAccountId, actor);
      return ok(result);
    } catch (e) {
      throw new ApiError(e instanceof Error ? e.message : 'Revaluation failed.', 400);
    }
  }

  if (body.action === 'revalueArAp') {
    try {
      const result = await revalueArAp(actor);
      return ok(result);
    } catch (e) {
      throw new ApiError(e instanceof Error ? e.message : 'AR/AP revaluation failed.', 400);
    }
  }

  return bad('Unknown action.');
});
