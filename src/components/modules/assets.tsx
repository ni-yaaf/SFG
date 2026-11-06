'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { api, useApi } from '@/lib/api-client';
import { EmptyState, FieldLabel, InlineSpinner, Money, SectionCard, StatusBadge, DateInput, MoneyInput } from '@/components/shared';
import { fmtDate } from '@/lib/dates';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { EntryDialog, AssetPurchaseForm } from './daily-entry/entry-forms';
import { fmtMVR } from '@/lib/money';

// SFG — asset register + straight-line depreciation + maintenance log.

export function AssetsModule() {
  const { data, loading, refresh } = useApi<{
    rows: { id: string; name: string; category: string; purchaseDate: string; costCents: number; usefulLifeMonths: number; residualCents: number; status: string; accumDepCents: number; bookValueCents: number; monthlyDepCents: number; fullyDepreciated: boolean; maintenance: { id: string; date: string; description: string; costCents: number }[] }[];
    totals: { cost: number; accumDep: number; bookValue: number };
  }>('/api/assets');

  const [maintFor, setMaintFor] = useState<string | null>(null);
  const [mDate, setMDate] = useState(new Date().toISOString().slice(0, 10));
  const [mDesc, setMDesc] = useState('');
  const [mCost, setMCost] = useState('');
  const [period, setPeriod] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  });

  const rows = data?.rows ?? [];
  const activeCount = rows.filter((r) => r.status === 'ACTIVE').length;

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-4">
        <SectionCard title="Assets"><p className="text-lg font-semibold tabular">{activeCount}</p></SectionCard>
        <SectionCard title="Cost"><p className="text-lg font-semibold tabular">{fmtMVR(data?.totals.cost ?? 0)}</p></SectionCard>
        <SectionCard title="Accumulated depreciation"><p className="text-lg font-semibold tabular">{fmtMVR(data?.totals.accumDep ?? 0)}</p></SectionCard>
        <SectionCard title="Book value"><p className="text-lg font-semibold tabular">{fmtMVR(data?.totals.bookValue ?? 0)}</p></SectionCard>
      </div>

      <SectionCard
        title="Asset register"
        description="Straight-line depreciation with monthly runs. Runs are idempotent — a month can never be double-depreciated."
        action={
          <div className="flex flex-wrap gap-2">
            <EntryDialog trigger={<Button size="sm">New asset</Button>} title="Record an asset purchase" description="Boats, dinghies, freezers, equipment — paid or on credit.">
              {(close) => <AssetPurchaseForm onDone={() => { close(); void refresh(); }} />}
            </EntryDialog>
            <div className="flex items-center gap-1">
              <input
                className="h-8 rounded-md border bg-transparent px-2 text-xs tabular"
                value={period}
                onChange={(e) => setPeriod(e.target.value)}
                placeholder="2026-11"
                aria-label="Depreciation period"
              />
              <Button
                size="sm"
                variant="outline"
                onClick={async () => {
                  try {
                    const res = await api.post<{ totalCents: number; assets: { name: string }[] }>('/api/assets', { action: 'depreciate', period });
                    toast.success(`Depreciation ${period} posted: ${fmtMVR(res.totalCents)} across ${res.assets.length} asset(s).`);
                    void refresh();
                  } catch (e) {
                    toast.error(e instanceof Error ? e.message : 'Depreciation failed.');
                  }
                }}
              >
                Run depreciation
              </Button>
            </div>
          </div>
        }
      >
        {loading && !data ? (
          <InlineSpinner />
        ) : rows.length === 0 ? (
          <EmptyState title="No assets recorded" hint="Boats, dinghies and refrigeration equipment belong here." />
        ) : (
          <div className="space-y-3">
            {rows.map((a) => (
              <div key={a.id} className="rounded-lg border p-3">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold">{a.name} <StatusBadge status={a.status} /></p>
                    <p className="text-xs text-muted-foreground">
                      {a.category.toLowerCase()} · purchased {fmtDate(a.purchaseDate)} · life {a.usefulLifeMonths} months
                    </p>
                  </div>
                  <Button size="sm" variant="outline" onClick={() => { setMaintFor(a.id); setMDesc(''); setMCost(''); }}>Log maintenance</Button>
                </div>
                <div className="grid gap-x-4 gap-y-1 text-xs sm:grid-cols-2 lg:grid-cols-5">
                  <p className="flex justify-between gap-2"><span className="text-muted-foreground">Cost</span><Money cents={a.costCents} /></p>
                  <p className="flex justify-between gap-2"><span className="text-muted-foreground">Residual</span><Money cents={a.residualCents} /></p>
                  <p className="flex justify-between gap-2"><span className="text-muted-foreground">Monthly dep.</span><span className="tabular">{fmtMVR(a.monthlyDepCents)}</span></p>
                  <p className="flex justify-between gap-2"><span className="text-muted-foreground">Accum. dep.</span><Money cents={a.accumDepCents} /></p>
                  <p className="flex justify-between gap-2 font-semibold"><span className="text-muted-foreground">Book value</span><Money cents={a.bookValueCents} colored /></p>
                </div>
                {a.maintenance.length > 0 ? (
                  <p className="mt-2 border-t pt-2 text-[11px] text-muted-foreground">
                    Maintenance: {a.maintenance.map((m) => `${fmtDate(m.date)} ${m.description}${m.costCents ? ` (${fmtMVR(m.costCents)})` : ''}`).join(' · ')}
                  </p>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </SectionCard>

      <Dialog open={!!maintFor} onOpenChange={(o) => !o && setMaintFor(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Maintenance log</DialogTitle>
            <p className="text-xs text-muted-foreground">Optional cost posts to Maintenance &amp; Repairs (5070).</p>
          </DialogHeader>
          <div className="space-y-2">
            <div>
              <FieldLabel>Date</FieldLabel>
              <DateInput value={mDate} onChange={setMDate} />
            </div>
            <div>
              <FieldLabel>What was done</FieldLabel>
              <Textarea rows={2} value={mDesc} onChange={(e) => setMDesc(e.target.value)} placeholder="e.g. Gas refill, propeller repair" />
            </div>
            <div>
              <FieldLabel hint="Zero is fine for a record-only log entry.">Cost</FieldLabel>
              <MoneyInput value={mCost} onChange={setMCost} />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setMaintFor(null)}>Cancel</Button>
            <Button
              size="sm"
              onClick={async () => {
                try {
                  await api.post('/api/assets', {
                    action: 'maintenance',
                    payload: {
                      assetId: maintFor,
                      date: new Date(mDate),
                      description: mDesc || 'Maintenance',
                      costCents: Math.round(parseFloat(mCost || '0') * 100) || 0,
                    },
                  });
                  toast.success('Maintenance logged.');
                  setMaintFor(null);
                  void refresh();
                } catch (e) {
                  toast.error(e instanceof Error ? e.message : 'Failed.');
                }
              }}
            >
              Save
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
