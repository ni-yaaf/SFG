import { NextRequest } from 'next/server';
import { guard, ok, ApiError } from '@/server/api';
import { db } from '@/lib/db';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Documents live outside the app tree under db/storage and are served only
// through the authenticated /api/documents/[id] endpoint.

const STORAGE_DIR = path.join(process.cwd(), 'db', 'storage');
const MAX_BYTES = 8 * 1024 * 1024; // 8 MB per file

export const GET = guard(async (req: NextRequest) => {
  const u = new URL(req.url);
  const transactionId = u.searchParams.get('transactionId');
  const where: Record<string, unknown> = {};
  if (transactionId) where.transactionId = transactionId;
  const rows = await db.document.findMany({ where, orderBy: { createdAt: 'desc' } });
  const storageBytes = rows.reduce((s, d) => s + d.sizeBytes, 0);
  return ok({ rows, storageBytes, storageDir: 'db/storage (server-side, auth-gated)' });
});

export const POST = guard(async (req: NextRequest) => {
  const form = await req.formData();
  const file = form.get('file') as File | null;
  if (!file) throw new ApiError('file is required.');
  if (file.size > MAX_BYTES) throw new ApiError(`File too large (max ${MAX_BYTES / 1024 / 1024} MB).`);
  const category = String(form.get('category') ?? 'OTHER');
  const transactionId = String(form.get('transactionId') ?? '') || null;
  const divisionId = String(form.get('divisionId') ?? '') || null;
  const description = String(form.get('description') ?? '');
  const buf = Buffer.from(await file.arrayBuffer());
  const id = randomBytes(12).toString('hex');
  const storageKey = `${id}-${file.name.replace(/[^\w.-]/g, '_')}`;
  await mkdir(STORAGE_DIR, { recursive: true });
  await writeFile(path.join(STORAGE_DIR, storageKey), buf);
  const doc = await db.document.create({
    data: {
      filename: file.name,
      storageKey,
      mimeType: file.type || 'application/octet-stream',
      sizeBytes: file.size,
      category,
      transactionId,
      divisionId,
      description,
    },
  });
  return ok(doc, 201);
});
