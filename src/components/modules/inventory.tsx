'use client';

import { useState } from 'react';
import { useApi } from '@/lib/api-client';
import { EmptyState, InlineSpinner, Money, Kg, SectionCard, StatusBadge } from '@/components/shared';
import { fmtDate } from '@/lib/dates';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { EntryDialog, PurchaseForm, SpoilageForm, AdjustmentForm } from './daily-entry/entry-forms';
import { fmtMVR, fmtPerKg } from '@/lib/money';
import { useAppCtx } from '@/store/app-ctx';

// SFG — inventory: weighted-average stock by species, movements, valuation.

export function InventoryModule() {
  const ctx = useAppCtx((s) => s.ctx);
  const { data, loading, refresh } = useApi<{
    valuation: { speciesId: string; name: string; weightG: number; valueCents: number; avgCentsPerKg: number }[];
    species: {
      id: string; name: string; onHandKg: number; valueCents: number; avgCostCents: number;
      inboundKg: number; inboundCostCents: number; soldKg: number; soldCostCents: number; soldRevenueCents: number; grossMarginCents: number; spoiledKg: number;
    }[];
    moves: { id: string; date: string; speciesName: string; direction: string; weightG: number; unitCostCents: number; totalCostCents: number; refType: string; memo: string }[];
  }>('/api/inventory');

  const totalValue = (data?.valuation ?? []).reduce((s, v) => s + v.valueCents, 0);
  const lowStock = (data?.species ?? []).filter((s) => s.onHandKg > 0 && s.onHandKg < (ctx?.settings?.lowStockKg ?? 50) * 1000);
  const dirLabel: Record<string, string> = { IN: 'Stock in', OUT: 'Sold/consumed', SPOIL: 'Spoilage', ADJUST: 'Correction' };

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <SectionCard title="Inventory value"><p className="text-lg font-semibold tabular">{fmtMVR(totalValue)}</p></SectionCard>
        <SectionCard title="Species tracked"><p className="text-lg font-semibold tabular">{data?.species.length ?? 0}</p></SectionCard>
        <SectionCard title="Low stock warnings">
          {lowStock.length === 0 ? (
            <p className="text-sm text-muted-foreground">None</p>
          ) : (
            <p className="text-sm font-medium text-[color:var(--gold)]">{lowStock.map((s) => s.name).join(', ')}</p>
          )}
        </SectionCard>
      </div>

      <SectionCard
        title="Fish inventory"
        description="Weighted-average costing: stock in at cost (trips & purchases), out at the running average. Negative stock is impossible by design."
        action={
          <div className="flex flex-wrap gap-2">
            <EntryDialog trigger={<Button size="sm">Fish purchase</Button>} title="Record a fish purchase" description="Fish bought from a supplier — enters stock at cost.">
              {(close) => <PurchaseForm onDone={() => { close(); void refresh(); }} />}
            </EntryDialog>
            <EntryDialog trigger={<Button size="sm" variant="outline">Spoilage</Button>} title="Record spoilage" description="Written off at weighted-average cost.">
              {(close) => <SpoilageForm onDone={() => { close(); void refresh(); }} />}
            </EntryDialog>
            <EntryDialog trigger={<Button size="sm" variant="outline">Stock correction</Button>} title="Correct stock" description="Quantity fix at a stated unit cost.">
              {(close) => <AdjustmentForm onDone={() => { close(); void refresh(); }} />}
            </EntryDialog>
          </div>
        }
      >
        <Tabs defaultValue="valuation">
          <TabsList>
            <TabsTrigger value="valuation">Valuation</TabsTrigger>
            <TabsTrigger value="movements">Movements</TabsTrigger>
          </TabsList>
          <TabsContent value="valuation" className="pt-3">
            {loading && !data ? (
              <InlineSpinner />
            ) : (data?.species ?? []).length === 0 ? (
              <EmptyState title="No species configured" hint="Species are created during setup, or with the demo dataset." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b text-left text-muted-foreground">
                      <th className="p-2 font-medium">Species</th>
                      <th className="p-2 text-right font-medium">On hand</th>
                      <th className="p-2 text-right font-medium">Avg cost</th>
                      <th className="p-2 text-right font-medium">Stock value</th>
                      <th className="p-2 text-right font-medium">Bought in</th>
                      <th className="p-2 text-right font-medium">Sold</th>
                      <th className="p-2 text-right font-medium">Gross margin</th>
                      <th className="p-2 text-right font-medium">Spoiled</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(data?.species ?? []).map((s) => (
                      <tr key={s.id} className="border-b">
                        <td className="p-2">{s.name}</td>
                        <td className="p-2 text-right tabular">{(s.onHandKg / 1000).toFixed(1)} kg</td>
                        <td className="p-2 text-right tabular">{s.avgCostCents ? fmtPerKg(s.avgCostCents) : '—'}</td>
                        <td className="p-2 text-right"><Money cents={s.valueCents} /></td>
                        <td className="p-2 text-right tabular">{(s.inboundKg / 1000).toFixed(0)} kg</td>
                        <td className="p-2 text-right tabular">{(s.soldKg / 1000).toFixed(0)} kg</td>
                        <td className="p-2 text-right"><Money cents={s.grossMarginCents} colored /></td>
                        <td className="p-2 text-right tabular">{(s.spoiledKg / 1000).toFixed(1)} kg</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="mt-2 text-xs text-muted-foreground">
                  Inventory value equals the general ledger balance of 1300 Fish Inventory — the valuation ties to the books by construction.
                </p>
              </div>
            )}
          </TabsContent>
          <TabsContent value="movements" className="pt-3">
            <div className="max-h-96 overflow-y-auto sfg-scroll">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-background">
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="p-2 font-medium">Date</th>
                    <th className="p-2 font-medium">Species</th>
                    <th className="p-2 font-medium">Direction</th>
                    <th className="p-2 text-right font-medium">Weight</th>
                    <th className="p-2 text-right font-medium">Unit cost</th>
                    <th className="p-2 text-right font-medium">Cost</th>
                    <th className="p-2 font-medium">Memo</th>
                  </tr>
                </thead>
                <tbody>
                  {(data?.moves ?? []).map((m) => (
                    <tr key={m.id} className="border-b">
                      <td className="p-2 tabular whitespace-nowrap">{fmtDate(m.date)}</td>
                      <td className="p-2">{m.speciesName}</td>
                      <td className="p-2">{dirLabel[m.direction] ?? m.direction}</td>
                      <td className="p-2 text-right"><Kg grams={m.weightG} /></td>
                      <td className="p-2 text-right tabular">{fmtPerKg(m.unitCostCents)}</td>
                      <td className="p-2 text-right"><Money cents={m.totalCostCents} /></td>
                      <td className="p-2 text-muted-foreground">{m.memo}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </TabsContent>
        </Tabs>
      </SectionCard>
    </div>
  );
}
