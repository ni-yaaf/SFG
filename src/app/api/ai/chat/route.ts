import { NextRequest } from 'next/server';
import { guard, ok, ApiError } from '@/server/api';
import { db } from '@/lib/db';
import { askAnalyst, type ChatTurn } from '@/server/ai/provider';
import { buildDigest } from '@/server/ai/digest';

// GET /api/ai/chat — history
export const GET = guard(async () => {
  const rows = await db.aiMessage.findMany({ orderBy: { ts: 'asc' }, take: 100 });
  const settings = await db.settings.findUnique({ where: { id: 'main' } });
  return ok({
    rows,
    provider: settings?.aiProvider ?? 'glm',
    hasGeminiKey: Boolean((settings?.geminiApiKey ?? '').trim() || process.env.GEMINI_API_KEY),
    geminiModel: settings?.geminiModel ?? 'gemini-flash-latest',
    note: 'The analyst is optional — the app is fully functional without it. It sees only a verified digest computed from the posted ledger; it can never modify anything.',
  });
});

// POST /api/ai/chat — { message }
export const POST = guard(async (req: NextRequest, { session }) => {
  const body = await req.json().catch(() => null);
  const message = String(body?.message ?? '').trim();
  if (!message) throw new ApiError('message is required.');
  if (message.length > 2000) throw new ApiError('Message too long (max 2000 characters).');

  const history = (await db.aiMessage.findMany({ orderBy: { ts: 'asc' }, take: 24 })) as ChatTurn[];
  const digest = await buildDigest();
  const result = await askAnalyst([...history, { role: 'user', content: message }], digest);

  await db.aiMessage.create({ data: { role: 'user', content: message, provider: result.provider } });
  if (result.ok) {
    await db.aiMessage.create({ data: { role: 'assistant', content: result.text, provider: result.provider } });
  }
  await db.auditLog.create({
    data: {
      actor: session?.user?.email ?? session?.email ?? 'admin',
      action: 'CREATE',
      entity: 'AiMessage',
      summary: `AI analyst query (${result.provider})${result.ok ? '' : ' — failed'}`,
    },
  });
  if (!result.ok) throw new ApiError(result.error ?? 'The analyst is unavailable.', 503);
  return ok({ role: 'assistant', content: result.text, provider: result.provider });
});

// DELETE /api/ai/chat — clear history
export const DELETE = guard(async () => {
  await db.aiMessage.deleteMany();
  return ok({ cleared: true });
});
