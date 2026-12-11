'use client';

import { useState } from 'react';
import { useApi } from '@/lib/api-client';
import { EmptyState, InlineSpinner, Money, SectionCard, StatCard, StatusBadge } from '@/components/shared';
import { fmtDate } from '@/lib/dates';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { EntryDialog, LoanReceivedForm, LoanIssuedForm, LoanRepaymentForm } from './daily-entry/entry-forms';

// SFG — loans & debts: payable and receivable, schedules, repayments.

interface LoanRow {
  id: string;
  loanNo: string;
  direction: string;
  counterparty: string;
  principalCents: number;
  interestBp: number;
  termMonths: number;
  startDate: string;
  status: string;
  remainingPrincipalCents: number;
  remainingInterestCents: number;
  paidPrincipalCents: number;
  paidInterestCents: number;
  progressPct: number;
  installments: { id: string; seq: number; dueDate: string; principalCents: number; interestCents: number; paidPrincipalCents: number; paidInterestCents: number; status: string; open?: number }[];
}

export function LoansModule() {
  const { data, loading, refresh } = useApi<{ rows: LoanRow[]; totals: { payableOutstanding: number; receivableOutstanding: number; payableInterestDue: number } }>('/api/loans');
  const [detailFor, setDetailFor] = useState<LoanRow | null>(null);
  const rows = data?.rows ?? [];
  const payables = rows.filter((l) => l.direction === 'PAYABLE');
  const receivables = rows.filter((l) => l.direction === 'RECEIVABLE');

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard label="SFG owes (payable)" cents={data?.totals.payableOutstanding ?? 0} tone={(data?.totals.payableOutstanding ?? 0) > 0 ? 'gold' : 'default'} />
        <StatCard label="Owed to SFG (receivable)" cents={data?.totals.receivableOutstanding ?? 0} tone="olive" />
        <StatCard label="Interest still due" cents={data?.totals.payableInterestDue ?? 0} />
      </div>

      <SectionCard
        title="Loans & debts"
        description="Principal and interest are always separated. Principal repayment never touches expenses; interest is expense (payable) or income (receivable)."
        action={
          <div className="flex flex-wrap gap-2">
            <EntryDialog trigger={<Button size="sm">Loan received</Button>} title="Record a loan SFG receives" description="From a bank or a person, with optional interest schedule.">
              {(close) => <LoanReceivedForm onDone={() => { close(); void refresh(); }} />}
            </EntryDialog>
            <EntryDialog trigger={<Button size="sm" variant="outline">Loan issued</Button>} title="Record a loan SFG gives" description="Money lent to a borrower.">
              {(close) => <LoanIssuedForm onDone={() => { close(); void refresh(); }} />}
            </EntryDialog>
          </div>
        }
      >
        {loading && !data ? (
          <InlineSpinner />
        ) : rows.length === 0 ? (
          <EmptyState title="No loans recorded" hint="Record a loan received or issued here." />
        ) : (
          <Tabs defaultValue="payable">
            <TabsList>
              <TabsTrigger value="payable">SFG owes ({payables.length})</TabsTrigger>
              <TabsTrigger value="receivable">Owed to SFG ({receivables.length})</TabsTrigger>
            </TabsList>
            {(['payable', 'receivable'] as const).map((dir) => {
              const list = dir === 'payable' ? payables : receivables;
              return (
                <TabsContent key={dir} value={dir} className="pt-3 space-y-3">
                  {list.length === 0 ? (
                    <EmptyState
                      title={dir === 'payable' ? 'No loans owed by SFG' : 'No loans owed to SFG'}
                      hint={dir === 'payable' ? 'Use Loan received when SFG borrows funds.' : 'Use Loan issued when SFG lends funds.'}
                    />
                  ) : list.map((l) => (
                    <div key={l.id} className="rounded-lg border p-3">
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="text-sm font-semibold">{l.loanNo} — {l.counterparty} <StatusBadge status={l.status} /></p>
                          <p className="text-xs text-muted-foreground">
                            {l.direction === 'PAYABLE' ? 'SFG owes' : 'Owed to SFG'} · from {fmtDate(l.startDate)}
                            {l.termMonths ? ` · ${l.termMonths} months` : ' · on demand'}
                            {l.interestBp ? ` · ${(l.interestBp / 100).toFixed(1)}%` : ' · interest-free'}
                          </p>
                        </div>
                        <div className="flex gap-2">
                          <Button size="sm" variant="outline" onClick={() => setDetailFor(l)}>Schedule & payments</Button>
                          {l.status === 'ACTIVE' ? (
                            <EntryDialog
                              trigger={<Button size="sm">Repayment</Button>}
                              title={`Repay ${l.loanNo}`}
                              description={l.direction === 'PAYABLE' ? 'Principal reduces the loan; interest is an expense.' : 'Principal reduces the receivable; interest is income.'}
                            >
                              {(close) => <LoanRepaymentForm loanId={l.id} loanNo={l.loanNo} direction={l.direction} onDone={() => { close(); void refresh(); }} />}
                            </EntryDialog>
                          ) : null}
                        </div>
                      </div>
                      <div className="grid gap-x-4 gap-y-1 text-xs sm:grid-cols-2 lg:grid-cols-4">
                        <p className="flex justify-between gap-2"><span className="text-muted-foreground">Principal</span><Money cents={l.principalCents} /></p>
                        <p className="flex justify-between gap-2"><span className="text-muted-foreground">Repaid</span><Money cents={l.paidPrincipalCents} /></p>
                        <p className="flex justify-between gap-2 font-semibold"><span className="text-muted-foreground">Outstanding principal</span><Money cents={l.remainingPrincipalCents} colored /></p>
                        <p className="flex justify-between gap-2"><span className="text-muted-foreground">Interest due</span><Money cents={l.remainingInterestCents} /></p>
                      </div>
                      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
                        <div className="h-full rounded-full bg-[color:var(--olive)]" style={{ width: `${l.progressPct}%` }} />
                      </div>
                      <p className="mt-1 text-right text-[10px] text-muted-foreground tabular">{l.progressPct}% repaid</p>
                    </div>
                  ))}
                </TabsContent>
              );
            })}
          </Tabs>
        )}
      </SectionCard>

      <Dialog open={!!detailFor} onOpenChange={(o) => !o && setDetailFor(null)}>
        <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto sfg-scroll">
          <DialogHeader>
            <DialogTitle>{detailFor?.loanNo} — {detailFor?.counterparty}</DialogTitle>
            <p className="text-xs text-muted-foreground">Repayment schedule (flat interest) and payments received.</p>
          </DialogHeader>
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th className="p-2 font-medium">#</th>
                <th className="p-2 font-medium">Due</th>
                <th className="p-2 text-right font-medium">Principal</th>
                <th className="p-2 text-right font-medium">Interest</th>
                <th className="p-2 text-right font-medium">Open</th>
                <th className="p-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {(detailFor?.installments ?? []).map((i) => (
                <tr key={i.id} className="border-b">
                  <td className="p-2 tabular">{i.seq}</td>
                  <td className="p-2 tabular">{fmtDate(i.dueDate)}</td>
                  <td className="p-2 text-right"><Money cents={i.principalCents} /></td>
                  <td className="p-2 text-right"><Money cents={i.interestCents} /></td>
                  <td className="p-2 text-right"><Money cents={(i.open ?? i.principalCents - i.paidPrincipalCents + (i.interestCents - i.paidInterestCents))} /></td>
                  <td className="p-2"><StatusBadge status={i.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </DialogContent>
      </Dialog>
    </div>
  );
}
