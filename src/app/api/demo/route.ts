import { NextRequest } from 'next/server';
import { guard, ok, ApiError } from '@/server/api';
import { seedDemoData } from '@/server/demo/seed';

// POST /api/demo — load the labelled demo dataset through the real posting engine
export const POST = guard(async (req: NextRequest) => {
  const body = await req.json().catch(() => null);
  if (body?.confirm !== 'LOAD') {
    throw new ApiError('Type LOAD to confirm. Every demo row is flagged and can be purged in one click.');
  }
  const result = await seedDemoData();
  if (!result.ok) throw new ApiError(result.error ?? 'Demo seed failed partway.', 500);
  return ok(result);
});
