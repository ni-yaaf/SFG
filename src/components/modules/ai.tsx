'use client';

import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { api, useApi } from '@/lib/api-client';
import { EmptyState, InlineSpinner, SectionCard } from '@/components/shared';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { useAppCtx } from '@/store/app-ctx';
import { cn } from '@/lib/utils';
import { Bot, Loader2, Send, Trash2, User } from 'lucide-react';

// SFG — optional AI financial analyst. Read-only: it sees a verified digest
// computed from the posted ledger at request time; it can never modify data.

const SUGGESTIONS = [
  'How profitable was SFG this month?',
  'Compare this month with the previous month.',
  'How much are we owed, and by whom?',
  'What are our largest expenses?',
  'Which fish species generates the highest profit?',
  'Are there unusual financial trends?',
  'Which payments are overdue?',
  'How is each division performing?',
];

export function AiModule() {
  const { data, refresh } = useApi<{
    rows: { role: string; content: string; provider: string; ts: string }[];
    provider: string;
    hasGeminiKey: boolean;
    note: string;
  }>('/api/ai/chat');
  const loadCtx = useAppCtx((s) => s.load);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [provider, setProvider] = useState<string>('');
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (data?.provider) setProvider(data.provider);
  }, [data?.provider]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [data?.rows.length, busy]);

  const send = async (text: string) => {
    const q = text.trim();
    if (!q || busy) return;
    setBusy(true);
    setMessage('');
    try {
      const res = await api.post<{ content: string }>('/api/ai/chat', { message: q });
      toast.success('Analyst replied.');
      void refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'The analyst is unavailable. The app works fine without it.');
    } finally {
      setBusy(false);
    }
  };

  const providerName = provider === 'gemini' ? 'Gemini' : 'Built-in analyst (GLM)';

  return (
    <div className="space-y-4">
      <SectionCard
        title="AI Financial Analyst"
        description="Ask about the verified books. The analyst receives only a digest computed from posted ledger figures — it cannot query the database, cannot modify or post anything, and must say when data is missing instead of inventing it."
        action={
          <div className="flex items-center gap-2">
            <select
              className="h-8 rounded-md border bg-transparent px-2 text-xs"
              value={provider}
              onChange={async (e) => {
                const next = e.target.value;
                try {
                  await api.patch('/api/settings', { aiProvider: next });
                  setProvider(next);
                  toast.success(next === 'gemini' ? 'Switched to Gemini. Enter the API key in Settings if you have not yet.' : 'Using the built-in analyst.');
                  void loadCtx();
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : 'Failed.');
                }
              }}
              aria-label="AI provider"
            >
              <option value="glm">Built-in analyst (no key needed)</option>
              <option value="gemini">Gemini (needs API key)</option>
            </select>
            <Button
              size="sm"
              variant="outline"
              onClick={async () => {
                await api.del('/api/ai/chat');
                toast.info('History cleared.');
                void refresh();
              }}
            >
              <Trash2 className="mr-1 h-4 w-4" /> Clear
            </Button>
          </div>
        }
      >
        <div className="mb-3 rounded-lg border border-border/70 bg-muted/25 px-3 py-2 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">Provider:</span> {providerName}
          {provider === 'gemini' ? (data?.hasGeminiKey ? ' · key configured' : ' · no key yet — add it in Settings → AI analyst') : ''} · {data?.note}
        </div>

        <div className="mb-3 flex max-h-96 flex-col gap-3 overflow-y-auto sfg-scroll rounded-xl border border-border/80 bg-muted/15 p-4">
          {(data?.rows ?? []).length === 0 && !busy ? (
            <EmptyState title="Ask your first question" hint="Every answer is grounded in the ledger digest for this moment — figures quoted are actuals with their periods." />
          ) : null}
          {(data?.rows ?? []).map((m, i) => (
            <div key={i} className={cn('flex gap-2', m.role === 'user' ? 'justify-end' : 'justify-start')}>
              <div className={cn('max-w-[85%] rounded-xl px-3.5 py-2.5 text-xs leading-relaxed', m.role === 'user' ? 'bg-primary text-primary-foreground' : 'border border-border/80 bg-card')}>
                <p className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold opacity-75">
                  {m.role === 'user' ? <User className="h-3 w-3" /> : <Bot className="h-3 w-3" />} {m.role === 'user' ? 'You' : `Analyst (${m.provider})`}
                </p>
                <p className="whitespace-pre-wrap">{m.content}</p>
              </div>
            </div>
          ))}
          {busy ? (
            <div className="flex justify-start">
              <div className="rounded-xl border border-border/80 bg-card px-3.5 py-2.5 text-xs">
                <span className="inline-flex items-center gap-2 text-muted-foreground">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[color:var(--gold)]" />
                  Computing the verified digest and asking the analyst…
                </span>
              </div>
            </div>
          ) : null}
          <div ref={endRef} />
        </div>

        <div className="mb-3 flex flex-wrap gap-1.5">
          {SUGGESTIONS.map((s) => (
            <button
              key={s}
              onClick={() => setMessage(s)}
              className="rounded-md border border-border/80 bg-muted/25 px-2.5 py-1 text-xs text-muted-foreground transition hover:border-[color:var(--gold)]/60 hover:bg-muted/50 hover:text-foreground"
            >
              {s}
            </button>
          ))}
        </div>

        <div className="flex gap-2">
          <Textarea
            rows={2}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void send(message);
              }
            }}
            placeholder="Ask about profitability, receivables, expenses, divisions, trends…"
          />
          <Button size="sm" disabled={busy || !message.trim()} onClick={() => void send(message)}>
            <Send className="h-4 w-4" />
          </Button>
        </div>
      </SectionCard>
    </div>
  );
}
