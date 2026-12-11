import { db } from '@/lib/db';
import { decryptSecret, encryptSecret, isEncryptedSecret } from '@/lib/secure-store';

// SFG — switchable AI provider (server-side only).
// 'glm'    : built-in z-ai-web-dev-sdk, no key required (default)
// 'gemini' : Google Gemini REST API, needs a key entered in Settings

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface ProviderResult {
  ok: boolean;
  text: string;
  provider: string;
  error?: string;
}

const SYSTEM_PROMPT = `You are the AI Financial Analyst inside SFG Finance & Operations, the accounting system of Saimaa Family Group (SFG), a family fishing business in Velidhoo, Noonu Atoll, Maldives.

RULES — these are hard requirements:
1. Use ONLY the figures provided in the VERIFIED FINANCIAL DIGEST of this conversation. Never invent, estimate, or guess any number. If a figure is not in the digest, say what is missing instead of estimating it.
2. Always reference the reporting period a figure comes from (e.g. "this month", "YTD", "as of <date>").
3. You are read-only. You cannot and must not suggest that you recorded, changed, or posted anything. Never modify transactions.
4. Distinguish clearly between ACTUALS (from the ledger) and any forward-looking commentary you offer, which must be labelled as an interpretation, not a fact.
5. Show your working for any arithmetic (e.g. margin = gross profit / revenue).
6. Currency is MVR (Maldivian Rufiyaa). Amounts are written like MVR 12,500.00.
7. If asked something outside finance (personal data, system credentials, unrelated topics), decline briefly and offer a finance-related alternative.
8. Be concise and practical: the reader is the business owner. Short paragraphs, concrete numbers.
9. When the digest marks a metric as unavailable, say "not available from the current books" — never substitute a market average or assumption.
10. Suggest areas needing management attention when the data shows them (overdue items, concentration, thin margins), but never fabricate a problem the digest does not support.`;

async function getActiveProvider(): Promise<{ provider: 'glm' | 'gemini'; geminiKey: string; geminiModel: string }> {
  const s = await db.settings.findUnique({ where: { id: 'main' } });
  const provider = s?.aiProvider === 'gemini' ? 'gemini' : 'glm';
  let key = s?.geminiApiKey ?? '';
  if (key) {
    if (isEncryptedSecret(key)) {
      key = decryptSecret(key);
    } else {
      // legacy plaintext key — migrate to encrypted storage on first read
      await db.settings.update({ where: { id: 'main' }, data: { geminiApiKey: encryptSecret(key) } });
    }
  } else if (process.env.GEMINI_API_KEY) {
    key = process.env.GEMINI_API_KEY;
  }
  return { provider, geminiKey: key, geminiModel: s?.geminiModel || 'gemini-flash-latest' };
}

export async function askAnalyst(history: ChatTurn[], digest: string): Promise<ProviderResult> {
  const { provider, geminiKey, geminiModel } = await getActiveProvider();
  if (provider === 'gemini' && !geminiKey.trim()) {
    return {
      ok: false,
      provider: 'gemini',
      text: '',
      error: 'Gemini is selected but no API key has been entered. Add the key in Settings → AI Financial Analyst, or switch back to the built-in analyst.',
    };
  }
  if (provider === 'glm') {
    return callGlm(history, digest);
  }
  return callGemini(history, digest, geminiKey, geminiModel);
}

async function callGlm(history: ChatTurn[], digest: string): Promise<ProviderResult> {
  try {
    const ZAI = (await import('z-ai-web-dev-sdk')).default;
    const zai = await ZAI.create();
    const messages = ([
      { role: 'system' as const, content: `${SYSTEM_PROMPT}\n\n---\n${digest}` },
      ...history,
    ] as { role: 'user' | 'system' | 'assistant'; content: string }[]);
    const res = await zai.chat.completions.create({ messages });
    const text = res?.choices?.[0]?.message?.content ?? '';
    if (!text.trim()) return { ok: false, provider: 'glm', text: '', error: 'The analyst returned an empty response. Try again.' };
    return { ok: true, provider: 'glm', text };
  } catch {
    return {
      ok: false,
      provider: 'glm',
      text: '',
      error: 'Built-in analyst (GLM) is not configured in this environment. Switch provider to Gemini and enter a Gemini API key in Settings → AI analyst.',
    };
  }
}

async function callGemini(history: ChatTurn[], digest: string, key: string, model: string): Promise<ProviderResult> {
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(key)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: `${SYSTEM_PROMPT}\n\n---\n${digest}` }] },
          contents: history.map((h) => ({ role: h.role === 'assistant' ? 'model' : 'user', parts: [{ text: h.content }] })),
          generationConfig: { temperature: 0.2, maxOutputTokens: 1200 },
        }),
      }
    );
    if (!res.ok) {
      const body = await res.text();
      return { ok: false, provider: 'gemini', text: '', error: `Gemini API error ${res.status}: ${body.slice(0, 200)}` };
    }
    const data = await res.json();
    const text = data?.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text ?? '').join('') ?? '';
    if (!text.trim()) return { ok: false, provider: 'gemini', text: '', error: 'Gemini returned an empty response.' };
    return { ok: true, provider: 'gemini', text };
  } catch (e) {
    return { ok: false, provider: 'gemini', text: '', error: e instanceof Error ? e.message : 'Gemini request failed.' };
  }
}
