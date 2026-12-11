import { NextRequest, NextResponse } from 'next/server';
import { guard, ok, ApiError } from '@/server/api';
import { db } from '@/lib/db';
import { readFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { MAX_UPLOAD_BYTES, ALLOWED_EXTENSIONS, isAllowedUpload, isSafeInline, checkMagic, mimeFor } from '@/lib/filetypes';
import { storageDir } from '@/lib/storage-dir';

// GET /api/documents/[id]?download=1 — auth-gated file access
// PATCH — attach/detach (JSON), or replace the file (multipart/form-data:
//        action=replace + file). The body is read exactly once — as JSON or
//        as form data, never both.
// DELETE — remove the record AND its physical file from storage
// Storage location: db/storage in production, or the disposable test
// directory named by SFG_STORAGE_DIR (see src/lib/storage-dir.ts).
const STORAGE_DIR = storageDir();

/** Resolve a storage key to an absolute path, refusing anything that would
 *  escape the storage directory (defence in depth — storage keys are
 *  server-generated, but never trust a stored path at delete time). */
function storagePath(storageKey: string): string | null {
  const resolved = path.resolve(STORAGE_DIR, storageKey);
  const root = path.resolve(STORAGE_DIR);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) return null;
  return resolved;
}

export const GET = guard(async (req: NextRequest, { params }) => {
  const { id } = await params;
  const doc = await db.document.findUnique({ where: { id } });
  if (!doc) throw new ApiError('Document not found.', 404);
  const target = storagePath(doc.storageKey);
  try {
    const buf = await readFile(/*turbopackIgnore: true*/ target ?? '');
    const download = new URL(req.url).searchParams.get('download') === '1';
    // Inline display only for a safe whitelist (PDF/images); anything else
    // downloads. Content-Type is derived server-side from the extension.
    const inline = !download && isSafeInline(doc.filename);
    return new NextResponse(new Uint8Array(buf), {
      headers: {
        'Content-Type': mimeFor(doc.filename),
        'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${encodeURIComponent(doc.filename)}"`,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, max-age=0',
      },
    });
  } catch {
    throw new ApiError('File content missing from storage.', 410);
  }
});

export const PATCH = guard(async (req: NextRequest, { params }) => {
  const { id } = await params;
  const doc = await db.document.findUnique({ where: { id } });
  if (!doc) throw new ApiError('Document not found.', 404);

  // multipart: file replacement (action=replace + file). Read the body ONCE —
  // as form data. Never call req.json() first: it consumes the stream and
  // breaks the formData() read that follows.
  if ((req.headers.get('content-type') ?? '').includes('multipart/form-data')) {
    const form = await req.formData();
    if (form.get('action') !== 'replace') throw new ApiError('Unsupported multipart patch (expected action=replace).');
    const file = form.get('file');
    if (!(file instanceof File)) throw new ApiError('file is required for replace.');
    if (file.size > MAX_UPLOAD_BYTES) throw new ApiError(`File too large (max ${MAX_UPLOAD_BYTES / 1024 / 1024} MB).`);
    if (!isAllowedUpload(file.name))
      throw new ApiError(`File type not allowed. Allowed extensions: ${ALLOWED_EXTENSIONS.join(', ')}.`);
    const { randomBytes } = await import('node:crypto');
    const { mkdir, writeFile } = await import('node:fs/promises');
    const buf = Buffer.from(await file.arrayBuffer());
    // content check: the file must match its extension's signature (magic bytes)
    const magic = checkMagic(file.name, buf);
    if (!magic.ok) throw new ApiError(magic.error);
    const storageKey = `${randomBytes(12).toString('hex')}-${file.name.replace(/[^\w.-]/g, '_')}`;
    await mkdir(STORAGE_DIR, { recursive: true });
    await writeFile(path.join(STORAGE_DIR, storageKey), buf);
    const replacement = await db.document.create({
      data: {
        filename: file.name,
        storageKey,
        mimeType: mimeFor(file.name),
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

  // JSON: attach/detach to a transaction (no file involved)
  const body = await req.json().catch(() => null);
  if (body?.transactionId !== undefined) {
    const updated = await db.document.update({ where: { id }, data: { transactionId: body.transactionId || null } });
    return ok(updated);
  }
  if (body?.action === 'replace') {
    throw new ApiError('Replace needs multipart/form-data with an "action=replace" field and a "file" field.');
  }
  throw new ApiError('Unsupported patch.');
});

export const DELETE = guard(async (_req: NextRequest, { params }) => {
  const { id } = await params;
  const doc = await db.document.findUnique({ where: { id } });
  if (!doc) throw new ApiError('Document not found.', 404);
  // remove the physical file together with the record — a delete that leaves
  // the file behind would silently leak storage. Path is safeguarded; a
  // missing file (already gone) is fine, any other failure aborts the delete.
  const target = storagePath(doc.storageKey);
  if (target) {
    try {
      await unlink(target);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new ApiError('Could not remove the file from storage — the record was kept.', 500);
      }
    }
  }
  await db.document.delete({ where: { id } });
  return ok({ deleted: true, fileRemoved: target != null });
});
