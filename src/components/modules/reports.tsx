'use client';

import { useState } from 'react';
import { useApi } from '@/lib/api-client';
import { EmptyState, InlineSpinner, SectionCard } from '@/components/shared';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { fmtMVR } from '@/lib/money';
import { cn } from '@/lib/utils';

// SFG — reports & analytics: ratios with honest N/A handling.

export function ReportsModule() {
  const [preset, setPreset] = useState('this-year');
  const { data, loading } = useApi<{
    metrics: { group: string; label: string; value: string | null; hint?: string }[];
    comparisons: { label: string; current: number; previous: number | null }[];
  }>(`/api/analytics?preset=${preset}`, [preset]);

  const groups = [...new Set((data?.metrics ?? []).map((m) => m.group))];
  const comparison = (c: { current: number; previous: number | null }) => {
    if (c.previous === null || c.previous === 0) return null;
    const pctChange = ((c.current - c.previous) / Math.abs(c.previous)) * 100;
    return pctChange;
  };

  return (
    <div className="space-y-4">
      <SectionCard
        title="Analytics"
        description="Ratios and operating metrics from the posted ledger. Metrics that lack the required inputs display N/A — nothing is estimated to fill a gap."
        action={
          <div className="flex flex-wrap gap-2">
            {['this-month', 'this-quarter', 'this-year', 'last-year'].map((p) => (
              <button
                key={p}
                onClick={() => setPreset(p)}
                className={`rounded-full border px-3 py-1 text-xs transition ${preset === p ? 'border-[color:var(--gold)] bg-[color:var(--gold-soft)]/60 font-medium' : 'hover:border-[color:var(--gold)]/50'}`}
              >
                {p.replace('-', ' ')}
              </button>
            ))}
          </div>
        }
      >
        {loading && !data ? (
          <InlineSpinner />
        ) : !data || data.metrics.length === 0 ? (
          <EmptyState title="No metrics yet" hint="Record some entries first — ratios need actuals." />
        ) : (
          <Tabs defaultValue={groups[0]}>
            <TabsList className="w-full flex-wrap h-auto">
              {groups.map((g) => (
                <TabsTrigger key={g} value={g} className="text-xs">{g}</TabsTrigger>
              ))}
              <TabsTrigger value="comparisons" className="text-xs">Comparisons</TabsTrigger>
            </TabsList>
            {groups.map((g) => (
              <TabsContent key={g} value={g} className="pt-3">
                <div className="grid gap-2 sm:grid-cols-2">
                  {data.metrics.filter((m) => m.group === g).map((m) => (
                    <div key={m.label} className="rounded-lg border p-3">
                      <p className="text-xs font-medium">{m.label}</p>
                      <p className={cn('mt-1 text-lg font-semibold tabular', m.value === null && 'text-muted-foreground')}>
                        {m.value ?? 'N/A — insufficient data'}
                      </p>
                      {m.hint ? <p className="mt-1 text-[11px] text-muted-foreground">{m.hint}</p> : null}
                    </div>
                  ))}
                </div>
              </TabsContent>
            ))}
            <TabsContent value="comparisons" className="pt-3">
              <div className="grid gap-2 sm:grid-cols-2">
                {(data.comparisons ?? []).map((c) => {
                  const pct = comparison(c);
                  return (
                    <div key={c.label} className="rounded-lg border p-3">
                      <p className="text-xs font-medium">{c.label}</p>
                      <p className="mt-1 text-lg font-semibold tabular">{fmtMVR(c.current)}</p>
                      <p className="mt-1 text-[11px] text-muted-foreground tabular">
                        previous {c.previous === null ? '—' : fmtMVR(c.previous)}
                        {pct !== null ? ` · ${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%` : ''}
                      </p>
                    </div>
                  );
                })}
              </div>
            </TabsContent>
          </Tabs>
        )}
      </SectionCard>
    </div>
  );
}
