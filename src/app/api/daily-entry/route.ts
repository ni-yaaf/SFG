import { NextRequest } from 'next/server';
import { guard, ok, bad, ApiError } from '@/server/api';
import { db } from '@/lib/db';
import { submitEntry, postDraft, discardDraft } from '@/server/posting/dispatch';
import { reverseTransaction } from '@/server/posting/reversal';

// POST /api/daily-entry — submit any daily-entry form (draft or post).
// body: { type, payload, mode: 'draft' | 'post' }

export const POST = guard(async (req: NextRequest, { session }) => {
  const body = await req.json().catch(() => null);
  const type = body?.type as string;
  const payload = body?.payload;
  const mode = body?.mode === 'draft' ? 'draft' : 'post';
  if (!type || payload === undefined) throw new ApiError('type and payload are required.');
  try {
    const result = await submitEntry(type, payload, {
      actor: session?.user?.email ?? session?.email ?? 'admin',
      draft: mode === 'draft',
    });
    return ok(result);
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Posting failed.';
    return bad(message, 400);
  }
});

// PATCH /api/daily-entry — post or discard an existing draft; reverse a posted tx
export const PATCH = guard(async (req: NextRequest, { session }) => {
  const body = await req.json().catch(() => null);
  const action = body?.action as string;
  const id = body?.id as string;
  if (!action || !id) throw new ApiError('action and id are required.');
  const actor = session?.user?.email ?? session?.email ?? 'admin';
  try {
    if (action === 'post') return ok(await postDraft(id, actor));
    if (action === 'discard') {
      await discardDraft(id, actor);
      return ok({ discarded: true });
    }
    if (action === 'reverse') {
      const result = await db.$transaction((tx) => reverseTransaction(tx, id, actor), { timeout: 30000 });
      return ok(result);
    }
    throw new ApiError(`Unknown action: ${action}`);
  } catch (e) {
    return bad(e instanceof Error ? e.message : 'Operation failed.', 400);
  }
});
