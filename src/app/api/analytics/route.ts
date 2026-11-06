import { NextRequest } from 'next/server';
import { guard, ok } from '@/server/api';
import { resolvePreset } from '@/lib/dates';
import { getAnalytics } from '@/server/reports/analytics';

// GET /api/analytics?preset=this-year|from&to
export const GET = guard(async (req: NextRequest) => {
  const u = new URL(req.url);
  const presetId = u.searchParams.get('preset') ?? 'this-year';
  const preset = resolvePreset(presetId) ?? resolvePreset('this-year')!;
  const from = u.searchParams.get('from') ? new Date(u.searchParams.get('from')!) : preset.from;
  const to = u.searchParams.get('to') ? new Date(u.searchParams.get('to')!) : preset.to;
  return ok(await getAnalytics({ from, to }));
});
