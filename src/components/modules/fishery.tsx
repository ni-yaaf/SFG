'use client';

import { useApi } from '@/lib/api-client';
import { EmptyState, InlineSpinner, Money, Kg, SectionCard, StatusBadge } from '@/components/shared';
import { fmtDate } from '@/lib/dates';
import { Button } from '@/components/ui/button';
import { EntryDialog, TripForm } from './daily-entry/entry-forms';
import { fmtMVR, fmtPerKg } from '@/lib/money';

// SFG — fishery operations: trips, catches, costs, per-trip profitability.

interface TripRow {
  id: string;
  tripNo: string;
  startDate: string;
  endDate: string | null;
  vessel: string;
  crew: string;
  fuelCents: number;
  otherCents: number;
  totalWeightG: number;
  costPerKgCents: number;
  totalCostCents: number;
  status: string;
  linkedRevenueCents: number;
  linkedCogsCents: number;
  linkedGrossProfitCents: number;
  catchRows: { speciesName: string; weightG: number; allocatedCostCents: number; unitCostCents: number }[];
}

export function FisheryModule() {
  const { data, loading, refresh } = useApi<{ rows: TripRow[] }>('/api/fishery');
  const rows = data?.rows ?? [];
  const totals = rows.reduce(
    (a, t) => ({
      weight: a.weight + t.totalWeightG,
      cost: a.cost + t.totalCostCents,
      revenue: a.revenue + t.linkedRevenueCents,
      gross: a.gross + t.linkedGrossProfitCents,
    }),
    { weight: 0, cost: 0, revenue: 0, gross: 0 }
  );

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-4">
        <SectionCard title="Total catch"><p className="text-lg font-semibold tabular">{(totals.weight / 1000).toFixed(1)} kg</p></SectionCard>
        <SectionCard title="Trip costs"><p className="text-lg font-semibold tabular">{fmtMVR(totals.cost)}</p></SectionCard>
        <SectionCard title="Revenue linked to trips"><p className="text-lg font-semibold tabular">{fmtMVR(totals.revenue)}</p></SectionCard>
        <SectionCard title="Gross profit on linked sales"><p className="text-lg font-semibold tabular">{fmtMVR(totals.gross)}</p></SectionCard>
      </div>

      <SectionCard
        title="Fishing trips"
        description="Trip costs are capitalised into inventory by weight share — giving a true cost per kilogram. A trip with no catch is expensed directly."
        action={
          <EntryDialog
            trigger={<Button size="sm">New trip</Button>}
            title="Record a fishing trip"
            description="Vessel, dates, crew, fuel & other costs, and the catch by species."
          >
            {(close) => <TripForm onDone={() => { close(); void refresh(); }} />}
          </EntryDialog>
        }
      >
        {loading && !data ? (
          <InlineSpinner />
        ) : rows.length === 0 ? (
          <EmptyState title="No trips recorded" hint="Record your first trip — costs and catch together." />
        ) : (
          <div className="max-h-[32rem] overflow-y-auto sfg-scroll">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-background">
                <tr className="border-b text-left text-muted-foreground">
                  <th className="p-2 font-medium">Trip</th>
                  <th className="p-2 font-medium">Date</th>
                  <th className="p-2 font-medium">Vessel</th>
                  <th className="p-2 font-medium">Catch</th>
                  <th className="p-2 text-right font-medium">Cost</th>
                  <th className="p-2 text-right font-medium">Cost/kg</th>
                  <th className="p-2 text-right font-medium">Linked revenue</th>
                  <th className="p-2 text-right font-medium">Gross profit</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((t) => (
                  <tr key={t.id} className="border-b align-top">
                    <td className="p-2 whitespace-nowrap">
                      {t.tripNo} <StatusBadge status={t.status} />
                      {t.crew ? <span className="block text-[10px] text-muted-foreground">{t.crew}</span> : null}
                    </td>
                    <td className="p-2 whitespace-nowrap tabular">{fmtDate(t.startDate)}</td>
                    <td className="p-2">{t.vessel}</td>
                    <td className="p-2 max-w-56">
                      {t.catchRows.length === 0 ? <span className="text-muted-foreground">no catch</span> : t.catchRows.map((c, i) => (
                        <p key={i} className="whitespace-nowrap">{c.speciesName}: <Kg grams={c.weightG} /> @ {fmtPerKg(c.unitCostCents)}</p>
                      ))}
                    </td>
                    <td className="p-2 text-right"><Money cents={t.totalCostCents} /></td>
                    <td className="p-2 text-right tabular">{t.costPerKgCents ? fmtPerKg(t.costPerKgCents) : '—'}</td>
                    <td className="p-2 text-right"><Money cents={t.linkedRevenueCents} /></td>
                    <td className="p-2 text-right"><Money cents={t.linkedGrossProfitCents} colored /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>
    </div>
  );
}
