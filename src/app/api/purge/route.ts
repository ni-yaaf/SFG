import { NextRequest } from 'next/server';
import { guard, ok, ApiError } from '@/server/api';
import { purgeDemoData } from '@/server/demo/seed';

// POST /api/purge — remove ONLY isDemo rows (explicit confirmation required)
export const POST = guard(async (req: NextRequest) => {
  const body = await req.json().catch(() => null);
  if (body?.confirm !== 'PURGE') {
    throw new ApiError('Type PURGE to confirm. Only the labelled demo dataset is deleted — real records are never touched.');
  }
  const result = await purgeDemoData();
  return ok(result);
});
