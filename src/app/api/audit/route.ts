import { NextRequest } from 'next/server';
import { guard, ok } from '@/server/api';
import { db } from '@/lib/db';

// GET /api/audit — audit trail (latest first)
export const GET = guard(async (req: NextRequest) => {
  const page = Math.max(1, parseInt(new URL(req.url).searchParams.get('page') ?? '1', 10) || 1);
  const pageSize = 60;
  const total = await db.auditLog.count();
  const rows = await db.auditLog.findMany({ orderBy: { ts: 'desc' }, skip: (page - 1) * pageSize, take: pageSize });
  return ok({ rows, total, page, pageSize });
});
