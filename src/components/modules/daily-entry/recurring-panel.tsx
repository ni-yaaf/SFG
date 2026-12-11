'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { api, useApi } from '@/lib/api-client';
import {
  ConfirmButton, DateInput, EmptyState, FieldLabel, InlineSpinner, Money, MoneyInput, OptionsSelect, SectionCard, StatusBadge, centsOf,
} from '@/components/shared';
import { fmtDate } from '@/lib/dates';
import { bankOptions, divisionOptions, expenseAccounts, incomeAccounts, useAppCtx } from '@/store/app-ctx';
import { useNav } from '@/store/nav';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';

interface RecurringRule {
  id: string;
  name: string;
  entryType: string;
  frequency: string;
  interval: number;
  dayOfMonth: number | null;
  nextRun: string;
  lastRun: string | null;
  amountMode: string;
  amountCents: number | null;
  accountName: string;
  bankName: string;
  divisionScope: string;
  autoPost: boolean;
  isActive: boolean;
  description: string;
}

interface RecurringRun {
  id: string;
  recurringId: string;
  date: string;
  amountCents: number;
  status: string;
  transactionId: string | null;
  txRef: string | null;
  txStatus: string | null;
  description: string;
}

export function RecurringPanel() {
  const ctx = useAppCtx((s) => s.ctx);
  const loadCtx = useAppCtx((s) => s.load);
  const go = useNav((s) => s.go);
  const { data, loading, refresh } = useApi<{ rows: RecurringRule[]; runs: RecurringRun[] }>('/api/recurring');
  const { data: loansData } = useApi<{ rows: { id: string; loanNo: string; counterparty: string; status: string }[] }>('/api/loans');

  const [createOpen, setCreateOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const [name, setName] = useState('');
  const [entryType, setEntryType] = useState<'EXPENSE' | 'INCOME' | 'LOAN_REPAYMENT'>('EXPENSE');
  const [frequency, setFrequency] = useState('MONTHLY');
  const [interval, setInterval] = useState('1');
  const [dayOfMonth, setDayOfMonth] = useState('1');
  const [startDate, setStartDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [amountMode, setAmountMode] = useState<'FIXED' | 'VARIABLE'>('FIXED');
  const [amount, setAmount] = useState('');
  const [category, setCategory] = useState('5060');
  const [bankAccountId, setBankAccountId] = useState(() => ctx?.bankAccounts[0]?.id ?? '');
  const [loanId, setLoanId] = useState('');
  const [divisionId, setDivisionId] = useState(() => ctx?.divisions[0]?.id ?? '');
  const [divisionScope, setDivisionScope] = useState('DIVISION');
  const [description, setDescription] = useState('');

  const banks = bankOptions(ctx);
  const divisions = divisionOptions(ctx);
  const activeLoans = (loansData?.rows ?? [])
    .filter((l) => l.status === 'ACTIVE')
    .map((l) => ({ value: l.id, label: `${l.loanNo} — ${l.counterparty}` }));
  const catOptions = entryType === 'EXPENSE' ? expenseAccounts(ctx) : incomeAccounts(ctx);

  const runAllDue = async () => {
    setBusy(true);
    try {
      const res = await api.post<{
        generated: { name: string; txRef: string; posted: boolean }[];
        skippedVariable: { name: string }[];
        errors: { name: string; error: string }[];
      }>('/api/recurring', { action: 'run' });
      if (res.generated.length > 0) {
        toast.success(`Generated ${res.generated.length} recurring transaction(s).`);
      } else if (res.skippedVariable.length > 0) {
        toast.info(`${res.skippedVariable.length} variable-amount rule(s) waiting for manual amounts.`);
      } else {
        toast.info('No due recurring occurrences to generate.');
      }
      if (res.errors.length > 0) {
        toast.error(`${res.errors[0].name}: ${res.errors[0].error}`);
      }
      void refresh();
      void loadCtx();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to run due rules.');
    } finally {
      setBusy(false);
    }
  };

  const createRule = async () => {
    const resolvedBank = bankAccountId || banks[0]?.value || '';
    if (!name.trim()) {
      toast.error('Enter a rule name.');
      return;
    }
    if (!resolvedBank) {
      toast.error('Select a cash or bank account.');
      return;
    }
    if (entryType === 'LOAN_REPAYMENT' && !loanId) {
      toast.error('Select a loan.');
      return;
    }
    const amtCents = amountMode === 'FIXED' ? (centsOf(amount) ?? 0) : null;
    if (amountMode === 'FIXED' && (!amtCents || amtCents <= 0)) {
      toast.error('Enter a valid fixed amount.');
      return;
    }

    setBusy(true);
    try {
      await api.post('/api/recurring', {
        name: name.trim(),
        entryType,
        frequency,
        interval: Math.max(1, parseInt(interval, 10) || 1),
        dayOfMonth: ['MONTHLY', 'QUARTERLY', 'ANNUAL'].includes(frequency) ? parseInt(dayOfMonth, 10) || 1 : null,
        startDate,
        amountMode,
        amountCents: amtCents,
        category: entryType === 'LOAN_REPAYMENT' ? null : category,
        bankAccountId: resolvedBank,
        loanId: entryType === 'LOAN_REPAYMENT' ? loanId : null,
        divisionId: divisionScope === 'HEAD_OFFICE' ? null : (divisionId || divisions[0]?.value || null),
        divisionScope,
        description: description.trim(),
      });
      toast.success('Recurring schedule saved.');
      setCreateOpen(false);
      setName('');
      setAmount('');
      setDescription('');
      void refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not create schedule.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <SectionCard
        title="Recurring schedules"
        description="Scheduled expenses, income, and loan repayments. Due items generate reviewable drafts by default so nothing posts silently unless auto-post is explicitly turned on."
        action={
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void runAllDue()}>
              Generate due drafts
            </Button>
            <Button size="sm" onClick={() => setCreateOpen(true)}>
              New schedule
            </Button>
          </div>
        }
      >
        {loading && !data ? (
          <InlineSpinner />
        ) : (data?.rows ?? []).length === 0 ? (
          <EmptyState title="No recurring schedules" hint="Create schedules for rent, electricity, salaries, or regular repayments." />
        ) : (
          <div className="space-y-2.5">
            {(data?.rows ?? []).map((r) => (
              <div key={r.id} className="rounded-lg border p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold">
                      {r.name} <StatusBadge status={r.isActive ? 'ACTIVE' : 'INACTIVE'} />
                    </p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {r.entryType.replace('_', ' ').toLowerCase()} · {r.accountName} · {r.bankName} · {r.frequency.toLowerCase()}
                      {r.interval > 1 ? ` (every ${r.interval})` : ''}
                    </p>
                    <p className="mt-0.5 text-xs text-muted-foreground tabular">
                      Next run: <span className="font-medium text-foreground">{fmtDate(r.nextRun)}</span>
                      {r.lastRun ? ` · last run ${fmtDate(r.lastRun)}` : ''}
                      {' · '}
                      {r.amountMode === 'VARIABLE' ? 'Variable amount' : <Money cents={r.amountCents ?? 0} />}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy || !r.isActive}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          const res = await api.post<{ generated: { txRef: string }[]; skippedVariable: { name: string }[]; errors: { error: string }[] }>('/api/recurring', {
                            action: 'runRule',
                            id: r.id,
                          });
                          if (res.generated.length > 0) {
                            toast.success(`Generated ${res.generated.map((g) => g.txRef).join(', ')}.`);
                          } else if (res.skippedVariable.length > 0) {
                            toast.info('Variable-amount rule — record the actual figure in Daily Entry.');
                          } else if (res.errors.length > 0) {
                            toast.error(res.errors[0].error);
                          } else {
                            toast.info('Not due yet (next run is in the future).');
                          }
                          void refresh();
                          void loadCtx();
                        } catch (e) {
                          toast.error(e instanceof Error ? e.message : 'Run failed.');
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      Run due
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={async () => {
                        try {
                          await api.patch('/api/recurring', { id: r.id, isActive: !r.isActive });
                          toast.success(r.isActive ? 'Schedule paused.' : 'Schedule resumed.');
                          void refresh();
                        } catch (e) {
                          toast.error(e instanceof Error ? e.message : 'Update failed.');
                        }
                      }}
                    >
                      {r.isActive ? 'Pause' : 'Resume'}
                    </Button>
                    <Button
                      size="sm"
                      variant={r.autoPost ? 'default' : 'outline'}
                      onClick={async () => {
                        try {
                          await api.patch('/api/recurring', { id: r.id, autoPost: !r.autoPost });
                          toast.success(r.autoPost ? 'Switched back to draft review.' : 'Auto-post enabled for future runs.');
                          void refresh();
                        } catch (e) {
                          toast.error(e instanceof Error ? e.message : 'Update failed.');
                        }
                      }}
                    >
                      {r.autoPost ? 'Auto-post on' : 'Draft mode'}
                    </Button>
                    <ConfirmButton
                      label="Delete"
                      title={`Delete schedule "${r.name}"?`}
                      description="Removes this recurring rule and any unposted drafts it created. Already-posted transactions stay in the ledger."
                      confirmLabel="Delete rule"
                      onConfirm={async () => {
                        await api.del(`/api/recurring?id=${encodeURIComponent(r.id)}`);
                        toast.success('Recurring schedule deleted.');
                        void refresh();
                        void loadCtx();
                      }}
                    />
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </SectionCard>

      <SectionCard title="Recent recurring runs" description="Transactions generated from schedules. Click any reference to review, post, or reverse it.">
        {(data?.runs ?? []).length === 0 ? (
          <EmptyState title="No runs yet" hint="Run due schedules above to generate draft or posted entries." />
        ) : (
          <div className="max-h-72 overflow-y-auto sfg-scroll">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-background">
                <tr className="border-b text-left text-muted-foreground">
                  <th className="p-2 font-medium">Date</th>
                  <th className="p-2 font-medium">Transaction</th>
                  <th className="p-2 font-medium">Description</th>
                  <th className="p-2 text-right font-medium">Amount</th>
                  <th className="p-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {(data?.runs ?? []).map((run) => (
                  <tr key={run.id} className="border-b">
                    <td className="p-2 tabular whitespace-nowrap">{fmtDate(run.date)}</td>
                    <td className="p-2">
                      {run.transactionId && run.txRef ? (
                        <button className="underline decoration-dotted" onClick={() => go('transactions', { openId: run.transactionId })}>
                          {run.txRef}
                        </button>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                    <td className="p-2 max-w-64 truncate">{run.description || '—'}</td>
                    <td className="p-2 text-right"><Money cents={run.amountCents} /></td>
                    <td className="p-2"><StatusBadge status={run.txStatus ?? run.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>New recurring schedule</DialogTitle>
          </DialogHeader>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <FieldLabel>Schedule name</FieldLabel>
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Harbor rent, Electricity, Crew salaries" />
            </div>
            <div>
              <FieldLabel>Entry type</FieldLabel>
              <select
                className="h-9 w-full rounded-md border bg-transparent px-2 text-sm"
                value={entryType}
                onChange={(e) => {
                  const next = e.target.value as 'EXPENSE' | 'INCOME' | 'LOAN_REPAYMENT';
                  setEntryType(next);
                  setCategory(next === 'EXPENSE' ? '5060' : '4100');
                }}
              >
                <option value="EXPENSE">Expense</option>
                <option value="INCOME">Other income</option>
                <option value="LOAN_REPAYMENT">Loan repayment</option>
              </select>
            </div>
            <div>
              <FieldLabel>Cash / bank account</FieldLabel>
              <OptionsSelect value={bankAccountId || banks[0]?.value || ''} onChange={setBankAccountId} options={banks} />
            </div>
            {entryType === 'LOAN_REPAYMENT' ? (
              <div className="sm:col-span-2">
                <FieldLabel>Loan</FieldLabel>
                <OptionsSelect value={loanId} onChange={setLoanId} options={activeLoans} placeholder="Select active loan" />
              </div>
            ) : (
              <div>
                <FieldLabel>Category</FieldLabel>
                <OptionsSelect value={category} onChange={setCategory} options={catOptions} />
              </div>
            )}
            <div>
              <FieldLabel>Frequency</FieldLabel>
              <select className="h-9 w-full rounded-md border bg-transparent px-2 text-sm" value={frequency} onChange={(e) => setFrequency(e.target.value)}>
                <option value="DAILY">Daily</option>
                <option value="WEEKLY">Weekly</option>
                <option value="MONTHLY">Monthly</option>
                <option value="QUARTERLY">Quarterly</option>
                <option value="ANNUAL">Annual</option>
              </select>
            </div>
            <div>
              <FieldLabel>Start / first run date</FieldLabel>
              <DateInput value={startDate} onChange={setStartDate} />
            </div>
            {['MONTHLY', 'QUARTERLY', 'ANNUAL'].includes(frequency) ? (
              <div>
                <FieldLabel hint="1–28">Day of month</FieldLabel>
                <Input type="number" min={1} max={28} value={dayOfMonth} onChange={(e) => setDayOfMonth(e.target.value)} />
              </div>
            ) : (
              <div>
                <FieldLabel>Repeat every (periods)</FieldLabel>
                <Input type="number" min={1} value={interval} onChange={(e) => setInterval(e.target.value)} />
              </div>
            )}
            <div>
              <FieldLabel>Amount mode</FieldLabel>
              <select className="h-9 w-full rounded-md border bg-transparent px-2 text-sm" value={amountMode} onChange={(e) => setAmountMode(e.target.value as 'FIXED' | 'VARIABLE')}>
                <option value="FIXED">Fixed amount</option>
                <option value="VARIABLE">Ask me each time</option>
              </select>
            </div>
            {amountMode === 'FIXED' ? (
              <div>
                <FieldLabel>Amount (MVR)</FieldLabel>
                <MoneyInput value={amount} onChange={setAmount} />
              </div>
            ) : null}
            {entryType !== 'LOAN_REPAYMENT' ? (
              <>
                <div>
                  <FieldLabel>Division scope</FieldLabel>
                  <select className="h-9 w-full rounded-md border bg-transparent px-2 text-sm" value={divisionScope} onChange={(e) => setDivisionScope(e.target.value)}>
                    <option value="DIVISION">Specific division</option>
                    <option value="SHARED">Shared across divisions</option>
                    <option value="HEAD_OFFICE">Head office</option>
                  </select>
                </div>
                {divisionScope === 'DIVISION' ? (
                  <div>
                    <FieldLabel>Division</FieldLabel>
                    <OptionsSelect value={divisionId || divisions[0]?.value || ''} onChange={setDivisionId} options={divisions} />
                  </div>
                ) : null}
              </>
            ) : null}
            <div className="sm:col-span-2">
              <FieldLabel>Notes (optional)</FieldLabel>
              <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Optional memo for generated entries" />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setCreateOpen(false)}>Cancel</Button>
            <Button size="sm" disabled={busy} onClick={() => void createRule()}>Save schedule</Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
