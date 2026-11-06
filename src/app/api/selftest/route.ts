import { guard, ok } from '@/server/api';
import { runSelfTest } from '@/server/selftest/run';
import { db } from '@/lib/db';

// POST /api/selftest — run the full accounting accuracy suite (rolled back)
export const POST = guard(async () => {
  const result = await runSelfTest();
  return ok(result);
});

// GET /api/selftest — last run
export const GET = guard(async () => {
  const last = await db.selfTestRun.findFirst({ orderBy: { ts: 'desc' } });
  return ok({ last });
});
