'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { api, useApi } from '@/lib/api-client';
import { ConfirmButton, EmptyState, InlineSpinner, Money, SectionCard, centsOf, MoneyInput, OptionsSelect } from '@/components/shared';
import { Button } from '@/components/ui/button';
import { useAppCtx, expenseAccounts, incomeAccounts } from '@/store/app-ctx';
import { fmtMVR } from '@/lib/money';
import { cn } from '@/lib/utils';

// SFG — budgets vs actuals with warnings, plus clearly-labelled forecasts.

export function BudgetsModule() {
  const ctx = useAppCtx((s) => s.ctx);
  const [year, setYear] = useState(new Date().getFullYear());
  const { data, loading, refresh } = useApi<{
    rows: { id: string; accountCode: string; accountName: string; type: string; targetCents: number; actualCents: number; varianceCents: number; usagePct: number | null; warning: string | null }[];
    forecast: { method: string; assumptions: string[]; monthlyRevenue: number; monthlyExpenses: number; monthlyNet: number; basedOn: string[] };
    actualsAvailable: boolean;
  }>(`/api/budgets?year=${year}`, [year]);

  const [acct, setAcct] = useState('5000');
  const [target, setTarget] = useState('');

  const isExpense = acct.startsWith('5');
  const acctOptions = isExpense ? expenseAccounts(ctx) : incomeAccounts(ctx);
  const rows = data?.rows ?? [];
  const overBudget = rows.filter((r) => r.warning === 'exceeded');
  const nearBudget = rows.filter((r) => r.warning === 'near');

  return (
    <div className="space-y-4">
      <SectionCard
        title="Budget vs actual"
        description="Amber at 90% of target, red on overrun. Budgets never block posting — they warn."
        action={
          <div className="flex items-center gap-2">
            <input
              type="number"
              className="h-8 w-24 rounded-md border bg-transparent px-2 text-sm tabular"
              value={year}
              onChange={(e) => setYear(parseInt(e.target.value, 10) || year)}
              aria-label="Budget year"
            />
          </div>
        }
      >
        {overBudget.length + nearBudget.length > 0 ? (
          <div className="mb-3 space-y-1.5 text-xs">
            {overBudget.map((r) => (
              <p key={r.id} className="rounded-lg border border-destructive/50 bg-destructive/5 p-2">
                <span className="font-semibold text-destructive">Over budget:</span> {r.accountName} — actual {fmtMVR(r.actualCents)} vs target {fmtMVR(r.targetCents)}.
              </p>
            ))}
            {nearBudget.map((r) => (
              <p key={r.id} className="rounded-lg border border-[color:var(--gold)]/50 bg-[color:var(--gold-soft)]/40 p-2">
                <span className="font-semibold">Approaching budget:</span> {r.accountName} at {r.usagePct?.toFixed(0)}%.
              </p>
            ))}
          </div>
        ) : null}

        {loading && !data ? (
          <InlineSpinner />
        ) : rows.length === 0 ? (
          <EmptyState title={`No budgets for ${year}`} hint="Add budget targets below." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="p-2 font-medium">Account</th>
                  <th className="p-2 text-right font-medium">Target</th>
                  <th className="p-2 text-right font-medium">Actual</th>
                  <th className="p-2 text-right font-medium">Variance</th>
                  <th className="p-2 font-medium">Usage</th>
                  <th className="p-2 text-right font-medium"></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className="border-b">
                    <td className="p-2">{r.accountCode} — {r.accountName}</td>
                    <td className="p-2 text-right"><Money cents={r.targetCents} /></td>
                    <td className="p-2 text-right"><Money cents={r.actualCents} /></td>
                    <td className="p-2 text-right"><Money cents={r.varianceCents} /></td>
                    <td className="p-2">
                      <div className="flex items-center gap-2">
                        <div className="h-1.5 w-24 overflow-hidden rounded-full bg-muted">
                          <div
                            className={cn('h-full rounded-full', r.warning === 'exceeded' ? 'bg-destructive' : r.warning === 'near' ? 'bg-[color:var(--gold)]' : 'bg-[color:var(--olive)]')}
                            style={{ width: `${Math.min(r.usagePct ?? 0, 100)}%` }}
                          />
                        </div>
                        <span className="tabular text-muted-foreground">{r.usagePct === null ? '—' : `${r.usagePct.toFixed(0)}%`}</span>
                      </div>
                    </td>
                    <td className="p-2 text-right">
                      <ConfirmButton
                        label="Delete"
                        title={`Delete budget for ${r.accountName}?`}
                        description={`This removes the ${year} target (${fmtMVR(r.targetCents)}). Actual ledger entries are unaffected.`}
                        confirmLabel="Delete budget"
                        variant="ghost"
                        onConfirm={async () => {
                          await api.del(`/api/budgets?id=${encodeURIComponent(r.id)}`);
                          toast.success('Budget removed.');
                          void refresh();
                        }}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="mt-4 grid gap-2 rounded-lg border p-3 sm:grid-cols-[1.4fr_1fr_auto]">
          <div>
            <p className="mb-1 text-xs font-medium">Account</p>
            <div className="flex gap-2">
              <select className="h-9 rounded-md border bg-transparent px-2 text-sm" value={isExpense ? 'EXP' : 'INC'} onChange={(e) => setAcct(e.target.value === 'EXP' ? '5000' : '4000')}>
                <option value="EXP">Expense budget</option>
                <option value="INC">Revenue target</option>
              </select>
              <div className="flex-1">
                <OptionsSelect value={acct} onChange={setAcct} options={acctOptions} />
              </div>
            </div>
          </div>
          <div>
            <p className="mb-1 text-xs font-medium">Annual target (MVR)</p>
            <MoneyInput value={target} onChange={setTarget} />
          </div>
          <div className="flex items-end">
            <Button
              size="sm"
              disabled={!target}
              onClick={async () => {
                try {
                  await api.post('/api/budgets', { year, accountId: acct, targetCents: centsOf(target) ?? 0 });
                  toast.success('Budget saved.');
                  setTarget('');
                  void refresh();
                } catch (e) {
                  toast.error(e instanceof Error ? e.message : 'Failed.');
                }
              }}
            >
              Save budget
            </Button>
          </div>
        </div>
      </SectionCard>

      <SectionCard title="Forecast" description={data?.forecast.method ?? ''}>
        {!data ? (
          <InlineSpinner />
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-lg border p-3">
                <p className="text-xs text-muted-foreground">Monthly revenue (estimate)</p>
                <p className="text-lg font-semibold tabular">{fmtMVR(data.forecast.monthlyRevenue)}</p>
              </div>
              <div className="rounded-lg border p-3">
                <p className="text-xs text-muted-foreground">Monthly expenses (estimate)</p>
                <p className="text-lg font-semibold tabular">{fmtMVR(data.forecast.monthlyExpenses)}</p>
              </div>
              <div className="rounded-lg border p-3">
                <p className="text-xs text-muted-foreground">Monthly net (estimate)</p>
                <p className="text-lg font-semibold tabular">{fmtMVR(data.forecast.monthlyNet)}</p>
              </div>
            </div>
            <ul className="mt-3 list-disc pl-5 text-xs text-muted-foreground">
              {data.forecast.assumptions.map((a, i) => (
                <li key={i}>{a}</li>
              ))}
            </ul>
            <p className="mt-2 text-[11px] text-muted-foreground">
              Based on: {data.forecast.basedOn.join(', ') || 'no history yet'}. Estimates — clearly not actuals.
            </p>
          </>
        )}
      </SectionCard>
    </div>
  );
}
