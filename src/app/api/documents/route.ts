import { NextRequest } from 'next/server';
import { guard, ok, ApiError } from '@/server/api';
import { db } from '@/lib/db';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { MAX_UPLOAD_BYTES, ALLOWED_EXTENSIONS, isAllowedUpload, checkMagic, mimeFor } from '@/lib/filetypes';
import { storageDir } from '@/lib/storage-dir';

// Documents live outside the app tree (db/storage in production; a disposable
// test environment may point its server at its own directory via
// SFG_STORAGE_DIR — see src/lib/storage-dir.ts) and are served only through
// the authenticated /api/documents/[id] endpoint.

const STORAGE_DIR = storageDir();
const MAX_BYTES = MAX_UPLOAD_BYTES; // 8 MB per file

export const GET = guard(async (req: NextRequest) => {
  const u = new URL(req.url);
  const transactionId = u.searchParams.get('transactionId');
  const where: Record<string, unknown> = {};
  if (transactionId) where.transactionId = transactionId;
  const rows = await db.document.findMany({ where, orderBy: { createdAt: 'desc' } });
  const txIds = [...new Set(rows.map((r) => r.transactionId).filter(Boolean) as string[])];
  const txs = txIds.length ? await db.transaction.findMany({ where: { id: { in: txIds } }, select: { id: true, ref: true, description: true } }) : [];
  const txById = new Map(txs.map((t) => [t.id, t]));
  const storageBytes = rows.reduce((s, d) => s + d.sizeBytes, 0);
  // Label for informational display only — never the actual (absolute) path.
  const storageLabel = process.env.SFG_STORAGE_DIR ? 'test storage directory' : 'db/storage';
  return ok({
    rows: rows.map((r) => ({
      ...r,
      txRef: r.transactionId ? txById.get(r.transactionId)?.ref ?? null : null,
      txDescription: r.transactionId ? txById.get(r.transactionId)?.description ?? null : null,
    })),
    storageBytes,
    storageDir: `${storageLabel} (server-side, auth-gated)`,
  });
});

export const POST = guard(async (req: NextRequest) => {
  const form = await req.formData();
  const file = form.get('file') as File | null;
  if (!file) throw new ApiError('file is required.');
  if (file.size > MAX_BYTES) throw new ApiError(`File too large (max ${MAX_BYTES / 1024 / 1024} MB).`);
  if (!isAllowedUpload(file.name))
    throw new ApiError(`File type not allowed. Allowed extensions: ${ALLOWED_EXTENSIONS.join(', ')}.`);
  const category = String(form.get('category') ?? 'OTHER');
  const transactionId = String(form.get('transactionId') ?? '') || null;
  const divisionId = String(form.get('divisionId') ?? '') || null;
  const description = String(form.get('description') ?? '');
  const buf = Buffer.from(await file.arrayBuffer());
  // content check: the file must match its extension's signature (magic bytes)
  const magic = checkMagic(file.name, buf);
  if (!magic.ok) throw new ApiError(magic.error);
  const id = randomBytes(12).toString('hex');
  const storageKey = `${id}-${file.name.replace(/[^\w.-]/g, '_')}`;
  await mkdir(STORAGE_DIR, { recursive: true });
  await writeFile(path.join(STORAGE_DIR, storageKey), buf);
  const doc = await db.document.create({
    data: {
      filename: file.name,
      storageKey,
      mimeType: mimeFor(file.name), // server-derived; never trust the client MIME
      sizeBytes: file.size,
      category,
      transactionId,
      divisionId,
      description,
    },
  });
  return ok(doc, 201);
});
