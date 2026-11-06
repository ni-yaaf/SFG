'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { api, useApi } from '@/lib/api-client';
import { EmptyState, InlineSpinner, Money, SectionCard, StatusBadge } from '@/components/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { fmtMVR } from '@/lib/money';

// SFG — divisions management + allocation + per-division performance.

export function DivisionsModule() {
  const { data, loading, refresh } = useApi<{
    rows: { id: string; code: string; name: string; description: string; status: string; allocation: number; isDefault: boolean; ownTransactions: number; sharedTransactions: number }[];
    breakdown: { divisionId: string; name: string; revenue: number; cogs: number; expenses: number; netProfit: number; ownRevenue: number; allocatedRevenue: number; isHeadOffice?: boolean }[];
    allocationMethod: string;
  }>('/api/divisions');
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');

  return (
    <div className="space-y-4">
      <SectionCard title="How shared expenses are allocated" description="Documented method — the same rule applies everywhere.">
        <p className="text-xs leading-relaxed">{data?.allocationMethod ?? '…'}</p>
      </SectionCard>

      <SectionCard
        title="Divisions"
        description="One central system, many divisions. Every entry is tagged division-specific, shared, or head-office."
        action={
          <div className="flex gap-2">
            <Input placeholder="New division name…" value={newName} onChange={(e) => setNewName(e.target.value)} />
            <Button
              size="sm"
              onClick={async () => {
                if (!newName.trim()) return;
                try {
                  await api.post('/api/divisions', { name: newName.trim(), description: newDesc });
                  toast.success('Division created.');
                  setNewName('');
                  setNewDesc('');
                  void refresh();
                } catch (e) {
                  toast.error(e instanceof Error ? e.message : 'Failed.');
                }
              }}
            >
              Add division
            </Button>
          </div>
        }
      >
        {newDesc !== '' ? null : null}
        <div className="mb-2">
          <Textarea rows={1} value={newDesc} onChange={(e) => setNewDesc(e.target.value)} placeholder="Description (optional) — saved with the next division you add" className="text-xs" />
        </div>
        {loading && !data ? (
          <InlineSpinner />
        ) : (
          <div className="space-y-2">
            {(data?.rows ?? []).map((d) => (
              <div key={d.id} className="flex flex-wrap items-center gap-3 rounded-lg border p-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold">
                    {d.name} {d.isDefault ? <span className="text-[10px] text-muted-foreground">(default)</span> : null} <StatusBadge status={d.status} />
                  </p>
                  <p className="text-xs text-muted-foreground">{d.description || '—'}</p>
                  <p className="mt-0.5 text-[11px] text-muted-foreground tabular">
                    {d.ownTransactions} own entries · shared pool: {d.sharedTransactions} · code {d.code}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <label className="text-xs text-muted-foreground">
                    Shared allocation
                    <input
                      type="number"
                      min={0}
                      max={100}
                      defaultValue={d.allocation}
                      className="ml-2 w-16 rounded-md border bg-transparent px-2 py-1 text-xs tabular"
                      onBlur={async (e) => {
                        const v = Math.min(100, Math.max(0, parseInt(e.target.value, 10) || 0));
                        if (v === d.allocation) return;
                        try {
                          await api.patch('/api/divisions', { id: d.id, allocation: v });
                          toast.success('Allocation updated.');
                          void refresh();
                        } catch (err) {
                          toast.error(err instanceof Error ? err.message : 'Failed.');
                        }
                      }}
                    />
                    %
                  </label>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={async () => {
                      try {
                        await api.patch('/api/divisions', { id: d.id, status: d.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE' });
                        void refresh();
                      } catch (e) {
                        toast.error(e instanceof Error ? e.message : 'Failed.');
                      }
                    }}
                  >
                    {d.status === 'ACTIVE' ? 'Deactivate' : 'Activate'}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </SectionCard>

      <SectionCard title="Division performance (this year)" description="Revenue, COGS and expenses per division, including each one's share of shared costs. Consolidated totals count every entry exactly once.">
        {(data?.breakdown ?? []).length === 0 ? (
          <EmptyState title="No data yet" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="p-2 font-medium">Division</th>
                  <th className="p-2 text-right font-medium">Revenue</th>
                  <th className="p-2 text-right font-medium">COGS</th>
                  <th className="p-2 text-right font-medium">Expenses</th>
                  <th className="p-2 text-right font-medium">Net result</th>
                </tr>
              </thead>
              <tbody>
                {(data?.breakdown ?? []).map((b) => (
                  <tr key={b.divisionId} className="border-b">
                    <td className="p-2">{b.name}</td>
                    <td className="p-2 text-right"><Money cents={b.revenue} /></td>
                    <td className="p-2 text-right"><Money cents={b.cogs} /></td>
                    <td className="p-2 text-right"><Money cents={b.expenses} /></td>
                    <td className="p-2 text-right"><Money cents={b.netProfit} colored /></td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-2 text-[11px] text-muted-foreground">
              Note: division columns include allocated shares of shared costs, so they may add up to more than the consolidated figure — that is the
              allocation at work, not double counting. The consolidated statements themselves count each entry once.
            </p>
          </div>
        )}
      </SectionCard>
    </div>
  );
}
