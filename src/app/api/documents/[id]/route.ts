import { NextRequest, NextResponse } from 'next/server';
import { guard, ok, ApiError } from '@/server/api';
import { db } from '@/lib/db';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

// GET /api/documents/[id]?download=1 — auth-gated file access
// PATCH — replace (history preserved via replacedById)
// DELETE — remove
const STORAGE_DIR = path.join(process.cwd(), 'db', 'storage');

export const GET = guard(async (req: NextRequest, { params }) => {
  const { id } = await params;
  const doc = await db.document.findUnique({ where: { id } });
  if (!doc) throw new ApiError('Document not found.', 404);
  try {
    const buf = await readFile(path.join(STORAGE_DIR, doc.storageKey));
    const download = new URL(req.url).searchParams.get('download') === '1';
    return new NextResponse(new Uint8Array(buf), {
      headers: {
        'Content-Type': doc.mimeType,
        'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${encodeURIComponent(doc.filename)}"`,
        'Cache-Control': 'private, max-age=0',
      },
    });
  } catch {
    throw new ApiError('File content missing from storage.', 410);
  }
});

export const PATCH = guard(async (req: NextRequest, { params }) => {
  const { id } = await params;
  const body = await req.json().catch(() => null);
  const doc = await db.document.findUnique({ where: { id } });
  if (!doc) throw new ApiError('Document not found.', 404);
  // attach/detach to a transaction or replace the file
  if (body?.transactionId !== undefined) {
    const updated = await db.document.update({ where: { id }, data: { transactionId: body.transactionId || null } });
    return ok(updated);
  }
  if (body?.action === 'replace') {
    const form = await req.formData();
    const file = form.get('file') as File | null;
    if (!file) throw new ApiError('file is required for replace.');
    const { randomBytes } = await import('node:crypto');
    const { writeFile } = await import('node:fs/promises');
    const storageKey = `${randomBytes(12).toString('hex')}-${file.name.replace(/[^\w.-]/g, '_')}`;
    await writeFile(path.join(STORAGE_DIR, storageKey), Buffer.from(await file.arrayBuffer()));
    const replacement = await db.document.create({
      data: {
        filename: file.name,
        storageKey,
        mimeType: file.type || 'application/octet-stream',
        sizeBytes: file.size,
        category: doc.category,
        transactionId: doc.transactionId,
        divisionId: doc.divisionId,
        description: `Replaces ${doc.filename}`,
      },
    });
    await db.document.update({ where: { id }, data: { replacedById: replacement.id } });
    return ok(replacement, 201);
  }
  throw new ApiError('Unsupported patch.');
});

export const DELETE = guard(async (_req: NextRequest, { params }) => {
  const { id } = await params;
  const doc = await db.document.findUnique({ where: { id } });
  if (!doc) throw new ApiError('Document not found.', 404);
  await db.document.delete({ where: { id } });
  return ok({ deleted: true });
});
