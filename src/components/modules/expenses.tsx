'use client';

import { useState } from 'react';
import { useApi } from '@/lib/api-client';
import { EmptyState, InlineSpinner, Money, SectionCard } from '@/components/shared';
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
        <div className="mb-3 flex flex-wrap gap-2">
          {['this-month', 'this-quarter', 'this-year', 'last-year'].map((p) => (
            <button
              key={p}
              onClick={() => setPreset(p)}
              className={`rounded-full border px-3 py-1 text-xs transition ${preset === p ? 'border-[color:var(--gold)] bg-[color:var(--gold-soft)]/60 font-medium' : 'hover:border-[color:var(--gold)]/50'}`}
            >
              {p.replace('-', ' ')}
            </button>
          ))}
          <span className="ml-auto text-xs text-muted-foreground">
            {data?.period.label ?? ''} · total <span className="tabular font-medium">{fmtMVR(total)}</span>
          </span>
        </div>

        <div className="mb-4 h-56">
          {chart.length === 0 ? (
            <EmptyState title="No expenses in this period" />
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chart} layout="vertical" margin={{ left: 24 }}>
                <CartesianGrid strokeDasharray="3 3" opacity={0.25} />
                <XAxis type="number" fontSize={11} tickFormatter={(v) => `${(v / 100000).toFixed(0)}k`} />
                <YAxis type="category" dataKey="name" fontSize={11} width={140} />
                <RTooltip formatter={(v: number) => fmtMVR(v)} contentStyle={{ fontSize: 12 }} />
                <Bar dataKey="amount" radius={[0, 4, 4, 0]}>
                  {chart.map((_, i) => (
                    <Cell key={i} fill={i === 0 ? 'var(--gold)' : 'var(--primary)'} />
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
