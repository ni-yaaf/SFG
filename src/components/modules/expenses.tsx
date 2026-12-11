'use client';

import { useState } from 'react';
import { useApi } from '@/lib/api-client';
import { ChartTooltip, EmptyState, InlineSpinner, Money, SectionCard, SegmentedControl } from '@/components/shared';
import { fmtDate } from '@/lib/dates';
import { Button } from '@/components/ui/button';
import { EntryDialog, ExpenseForm } from './daily-entry/entry-forms';
import { fmtMVR } from '@/lib/money';
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip as RTooltip, XAxis, YAxis } from 'recharts';

// SFG — expenses by category with period filter and quick entry.

export function ExpensesModule() {
  const [preset, setPreset] = useState('this-year');
  const { data, loading, refresh } = useApi<{
    period: { label: string };
    byAccount: { name: string; amount: number }[];
    rows: { id: string; ref: string; date: string; description: string; amountCents: number; accountName: string | null; divisionName: string | null }[];
  }>(`/api/expenses?preset=${preset}`, [preset]);

  const chart = (data?.byAccount ?? []).filter((x) => x.amount > 0).sort((a, b) => b.amount - a.amount).slice(0, 10);
  const total = (data?.byAccount ?? []).reduce((s, x) => s + x.amount, 0);

  return (
    <div className="space-y-4">
      <SectionCard
        title="Expenses"
        description="Spending by category, from posted entries only. Budget warnings appear in Budgets & Forecasts."
        action={
          <EntryDialog
            trigger={<Button size="sm">New expense</Button>}
            title="Record an expense"
            description="Paid now, part-paid, or on credit to a supplier."
          >
            {(close) => <ExpenseForm onDone={() => { close(); void refresh(); }} />}
          </EntryDialog>
        }
      >
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <SegmentedControl
            value={preset}
            onChange={setPreset}
            options={[
              { id: 'this-month', label: 'This month' },
              { id: 'this-quarter', label: 'This quarter' },
              { id: 'this-year', label: 'This year' },
              { id: 'last-year', label: 'Last year' },
            ]}
          />
          <span className="text-xs text-muted-foreground">
            {data?.period.label ?? ''} · Total <span className="font-semibold text-foreground tabular">{fmtMVR(total)}</span>
          </span>
        </div>

        <div className="mb-5 h-56">
          {chart.length === 0 ? (
            <EmptyState title="No expenses in this period" />
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chart} layout="vertical" margin={{ top: 4, right: 16, left: 12, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="var(--border)" strokeOpacity={0.7} />
                <XAxis type="number" fontSize={11} tickFormatter={(v) => `${(v / 100000).toFixed(0)}k`} tickLine={false} axisLine={false} stroke="var(--muted-foreground)" />
                <YAxis type="category" dataKey="name" fontSize={11} width={140} tickLine={false} axisLine={false} stroke="var(--muted-foreground)" />
                <RTooltip content={<ChartTooltip />} />
                <Bar dataKey="amount" name="Spending" radius={[0, 5, 5, 0]} maxBarSize={22}>
                  {chart.map((_, i) => (
                    <Cell key={i} fill={i === 0 ? 'var(--chart-1)' : 'var(--chart-3)'} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          )}
        </div>

        {loading && !data ? (
          <InlineSpinner />
        ) : (
          <div className="max-h-96 overflow-y-auto sfg-scroll">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-background">
                <tr className="border-b text-left text-muted-foreground">
                  <th className="p-2 font-medium">Date</th>
                  <th className="p-2 font-medium">Ref</th>
                  <th className="p-2 font-medium">Description</th>
                  <th className="p-2 font-medium">Category</th>
                  <th className="p-2 font-medium">Division</th>
                  <th className="p-2 text-right font-medium">Amount</th>
                </tr>
              </thead>
              <tbody>
                {(data?.rows ?? []).map((t) => (
                  <tr key={t.id} className="border-b">
                    <td className="p-2 whitespace-nowrap tabular">{fmtDate(t.date)}</td>
                    <td className="p-2">{t.ref}</td>
                    <td className="p-2 max-w-72 truncate">{t.description}</td>
                    <td className="p-2">{t.accountName ?? '—'}</td>
                    <td className="p-2">{t.divisionName ?? '—'}</td>
                    <td className="p-2 text-right"><Money cents={t.amountCents} /></td>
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
