'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { api, useApi } from '@/lib/api-client';
import { ConfirmButton, EmptyState, FieldLabel, InlineSpinner, Money, MoneyInput, SectionCard, DateInput } from '@/components/shared';
import { fmtDate } from '@/lib/dates';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { EntryDialog, DepositForm, WithdrawalForm, TransferForm, BankChargeForm, BankInterestForm } from './daily-entry/entry-forms';
import { useAppCtx } from '@/store/app-ctx';
import { fmtMVR } from '@/lib/money';
import { cn } from '@/lib/utils';

// SFG — bank accounts + reconciliation workspace.

export function BankModule() {
  const ctx = useAppCtx((s) => s.ctx);
  const { data, loading, refresh } = useApi<{
    rows: { id: string; name: string; type: string; currency: string; bankName: string; accountNo: string; bookBalanceCents: number; recent: { date: string; ref: string; memo: string; inflow: number; outflow: number; balance: number }[] }[];
  }>('/api/bank');
  const [reconFor, setReconFor] = useState<string | null>(null);

  const totalCash = (data?.rows ?? []).filter((r) => r.type === 'CASH').reduce((s, r) => s + r.bookBalanceCents, 0);
  const totalBank = (data?.rows ?? []).filter((r) => r.type === 'BANK').reduce((s, r) => s + r.bookBalanceCents, 0);

  // new account dialog
  const [newOpen, setNewOpen] = useState(false);
  const [nName, setNName] = useState('');
  const [nType, setNType] = useState('BANK');
  const [nCurrency, setNCurrency] = useState('MVR');
  const [nBankName, setNBankName] = useState('');
  const [nNo, setNNo] = useState('');
  const [nOpening, setNOpening] = useState('');

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <SectionCard title="Cash on hand"><p className="text-lg font-semibold tabular">{fmtMVR(totalCash)}</p></SectionCard>
        <SectionCard title="Bank balances"><p className="text-lg font-semibold tabular">{fmtMVR(totalBank)}</p></SectionCard>
        <SectionCard title="Accounts"><p className="text-lg font-semibold tabular">{data?.rows.length ?? 0}</p></SectionCard>
      </div>

      <SectionCard
        title="Cash & bank accounts"
        description="Each account has its own book derived from journal lines. Deposits, withdrawals, transfers, charges and interest post through the engine."
        action={
          <div className="flex flex-wrap gap-2">
            {[
              { label: 'Deposit', Form: DepositForm },
              { label: 'Withdraw', Form: WithdrawalForm },
              { label: 'Transfer', Form: TransferForm },
              { label: 'Bank charge', Form: BankChargeForm },
              { label: 'Interest', Form: BankInterestForm },
            ].map(({ label, Form }) => (
              <EntryDialog key={label} trigger={<Button size="sm" variant="outline">{label}</Button>} title={label}>
                {(close) => <Form onDone={() => { close(); void refresh(); }} />}
              </EntryDialog>
            ))}
            <Button size="sm" onClick={() => setNewOpen(true)}>New account</Button>
          </div>
        }
      >
        {loading && !data ? (
          <InlineSpinner />
        ) : (data?.rows ?? []).length === 0 ? (
          <EmptyState title="No accounts yet" hint="Create a cash box and at least one bank account." />
        ) : (
          <div className="space-y-3">
            {(data?.rows ?? []).map((a) => (
              <div key={a.id} className="rounded-lg border p-3">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold">
                      {a.name} <span className="text-[10px] uppercase text-muted-foreground">{a.type === 'CASH' ? 'cash' : a.bankName || 'bank'}{a.currency === 'USD' ? ' · USD' : ''}</span>
                    </p>
                    <p className="text-xs text-muted-foreground">{a.accountNo || '—'}</p>
                  </div>
                  <div className="flex items-center gap-3">
                    <p className="text-sm font-semibold"><Money cents={a.bookBalanceCents} /></p>
                    <Button size="sm" variant="outline" onClick={() => setReconFor(a.id)}>Reconcile</Button>
                  </div>
                </div>
                <details>
                  <summary className="cursor-pointer text-xs text-muted-foreground">Recent book entries ({a.recent.length})</summary>
                  <div className="mt-2 max-h-48 overflow-y-auto sfg-scroll">
                    <table className="w-full text-xs">
                      <thead className="sticky top-0 bg-background">
                        <tr className="border-b text-left text-muted-foreground">
                          <th className="p-2 font-medium">Date</th>
                          <th className="p-2 font-medium">Entry</th>
                          <th className="p-2 font-medium">Memo</th>
                          <th className="p-2 text-right font-medium">In</th>
                          <th className="p-2 text-right font-medium">Out</th>
                          <th className="p-2 text-right font-medium">Balance</th>
                        </tr>
                      </thead>
                      <tbody>
                        {a.recent.map((r, i) => (
                          <tr key={i} className="border-b">
                            <td className="p-2 tabular whitespace-nowrap">{fmtDate(r.date)}</td>
                            <td className="p-2">{r.ref}</td>
                            <td className="p-2">{r.memo}</td>
                            <td className="p-2 text-right tabular">{r.inflow ? fmtMVR(r.inflow) : ''}</td>
                            <td className="p-2 text-right tabular">{r.outflow ? fmtMVR(r.outflow) : ''}</td>
                            <td className="p-2 text-right tabular">{fmtMVR(r.balance)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </details>
              </div>
            ))}
          </div>
        )}
      </SectionCard>

      {/* new account dialog */}
      <Dialog open={newOpen} onOpenChange={setNewOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>New cash/bank account</DialogTitle>
            <p className="text-xs text-muted-foreground">Opening balances post to Opening Balance Equity (3900).</p>
          </DialogHeader>
          <div className="space-y-2">
            <div>
              <FieldLabel>Account name</FieldLabel>
              <Input value={nName} onChange={(e) => setNName(e.target.value)} placeholder="e.g. BML — Savings" />
            </div>
            <div className="grid gap-2 sm:grid-cols-3">
              <div>
                <FieldLabel>Type</FieldLabel>
                <select className="h-9 w-full rounded-md border bg-transparent px-2 text-sm" value={nType} onChange={(e) => setNType(e.target.value)}>
                  <option value="BANK">Bank</option>
                  <option value="CASH">Cash box</option>
                </select>
              </div>
              <div>
                <FieldLabel hint="USD accounts hold dollars; the books keep their MVR value.">Currency</FieldLabel>
                <select className="h-9 w-full rounded-md border bg-transparent px-2 text-sm" value={nCurrency} onChange={(e) => setNCurrency(e.target.value)}>
                  <option value="MVR">MVR</option>
                  <option value="USD">USD</option>
                </select>
              </div>
              <div>
                <FieldLabel>Opening balance</FieldLabel>
                <MoneyInput value={nOpening} onChange={setNOpening} />
              </div>
            </div>
            {nType === 'BANK' ? (
              <div className="grid gap-2 sm:grid-cols-2">
                <div>
                  <FieldLabel>Bank name</FieldLabel>
                  <Input value={nBankName} onChange={(e) => setNBankName(e.target.value)} />
                </div>
                <div>
                  <FieldLabel>Account number</FieldLabel>
                  <Input value={nNo} onChange={(e) => setNNo(e.target.value)} />
                </div>
              </div>
            ) : null}
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setNewOpen(false)}>Cancel</Button>
            <Button
              size="sm"
              onClick={async () => {
                try {
                  await api.post('/api/bank', {
                    action: 'create',
                    name: nName,
                    type: nType,
                    currency: nCurrency,
                    bankName: nBankName,
                    accountNo: nNo,
                    openingCents: Math.round(parseFloat(nOpening || '0') * 100) || 0,
                  });
                  toast.success('Account created.');
                  setNewOpen(false);
                  setNName('');
                  setNOpening('');
                  setNCurrency('MVR');
                  void refresh();
                } catch (e) {
                  toast.error(e instanceof Error ? e.message : 'Failed.');
                }
              }}
            >
              Create
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {reconFor ? <ReconciliationWorkspace accountId={reconFor} onClose={() => { setReconFor(null); void refresh(); }} /> : null}
      <span className="hidden">{ctx ? '' : ''}</span>
    </div>
  );
}

function ReconciliationWorkspace({ accountId, onClose }: { accountId: string; onClose: () => void }) {
  const { data, refresh, loading } = useApi<{
    account: { id: string; name: string; type: string };
    statementLines: { id: string; date: string; description: string; amountCents: number; matchedLineId: string | null }[];
    bookRows: { lineId: string; date: string; ref: string; memo: string; inflow: number; outflow: number }[];
    totals: { statementCount: number; matched: number; unmatchedStatement: number; unmatchedBook: number };
    unmatchedStatement: { id: string; date: string; description: string; amountCents: number }[];
    unmatchedBook: { lineId: string; date: string; ref: string; memo: string; inflow: number; outflow: number }[];
    suggestions: { stmtId: string; description: string; date: string; amountCents: number; candidates: { lineId: string; memo: string; date: string; ref: string }[] }[];
    history: { id: string; periodEnd: string; statementCents: number; bookCents: number; differenceCents: number; status: string; notes: string; confirmedAt: string | null }[];
    bookBalanceCents: number;
  }>(`/api/reconciliation?accountId=${accountId}`, [accountId]);

  const [csv, setCsv] = useState('');
  const [importOpen, setImportOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [periodEnd, setPeriodEnd] = useState(new Date().toISOString().slice(0, 10));
  const [statementBalance, setStatementBalance] = useState('');
  const [notes, setNotes] = useState('');

  const bookBalance = data?.bookBalanceCents ?? 0;
  const stmtEntered = Math.round(parseFloat(statementBalance || '0') * 100) || 0;
  const difference = stmtEntered - bookBalance;

  return (
    <SectionCard
      title={`Reconciliation — ${data?.account.name ?? ''}`}
      description="Match the bank statement against the book. Differences are displayed, never forced away."
      action={
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => setImportOpen(true)}>Import statement CSV</Button>
          {data && data.unmatchedStatement.length === 0 && data.statementLines.length > 0 ? (
            <Button size="sm" onClick={() => setConfirmOpen(true)}>Confirm reconciliation</Button>
          ) : data && data.statementLines.length > 0 ? (
            <Button size="sm" variant="outline" onClick={() => setConfirmOpen(true)}>Confirm with difference…</Button>
          ) : null}
          <Button size="sm" variant="ghost" onClick={onClose}>Close</Button>
        </div>
      }
    >
      <Tabs defaultValue="matching">
        <TabsList>
          <TabsTrigger value="matching">Matching</TabsTrigger>
          <TabsTrigger value="history">History</TabsTrigger>
        </TabsList>
        <TabsContent value="matching" className="pt-3 space-y-3">
          {loading && !data ? <InlineSpinner /> : null}
          {data ? (
            <>
              <div className="grid gap-3 sm:grid-cols-4 text-xs">
                <div className="rounded-lg border p-2"><p className="text-muted-foreground">Book balance</p><p className="text-sm font-semibold"><Money cents={bookBalance} /></p></div>
                <div className="rounded-lg border p-2"><p className="text-muted-foreground">Statement lines</p><p className="text-sm font-semibold tabular">{data.totals.statementCount}</p></div>
                <div className="rounded-lg border p-2"><p className="text-muted-foreground">Matched</p><p className="text-sm font-semibold tabular">{data.totals.matched}</p></div>
                <div className="rounded-lg border p-2"><p className="text-muted-foreground">Unmatched</p><p className="text-sm font-semibold tabular">{data.totals.unmatchedStatement} stmt / {data.totals.unmatchedBook} book</p></div>
              </div>

              {data.statementLines.length === 0 ? (
                <EmptyState title="No statement imported" hint="Import the bank statement CSV to start matching. Columns: date, description, amount (or deposit/withdrawal)." />
              ) : (
                <>
                  {data.suggestions.length > 0 ? (
                    <div className="rounded-lg border border-[color:var(--gold)]/40 bg-[color:var(--gold-soft)]/30 p-3">
                      <p className="mb-2 text-xs font-semibold">Suggested matches (same amount within 3 days)</p>
                      {data.suggestions.map((s) => (
                        <div key={s.stmtId} className="mb-2 rounded border bg-background p-2 text-xs">
                          <p className="font-medium">{s.description} — <span className="tabular">{fmtMVR(s.amountCents)} · {fmtDate(s.date)}</span></p>
                          <div className="mt-1 flex flex-wrap gap-1.5">
                            {s.candidates.map((c) => (
                              <Button
                                key={c.lineId}
                                size="sm"
                                variant="outline"
                                onClick={async () => {
                                  try {
                                    await api.post('/api/reconciliation', { action: 'match', accountId, statementLineId: s.stmtId, bookLineId: c.lineId });
                                    toast.success('Matched.');
                                    void refresh();
                                  } catch (e) {
                                    toast.error(e instanceof Error ? e.message : 'Failed.');
                                  }
                                }}
                              >
                                {c.memo} ({c.ref})
                              </Button>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : null}

                  <div className="grid gap-3 lg:grid-cols-2">
                    <div className="rounded-lg border p-2">
                      <p className="mb-2 text-xs font-semibold">Unmatched statement lines</p>
                      <div className="max-h-72 overflow-y-auto sfg-scroll">
                        <table className="w-full text-xs">
                          <tbody>
                            {data.unmatchedStatement.map((s) => (
                              <tr key={s.id} className="border-b">
                                <td className="p-1.5 tabular whitespace-nowrap">{fmtDate(s.date)}</td>
                                <td className="p-1.5">{s.description}</td>
                                <td className="p-1.5 text-right tabular">{fmtMVR(s.amountCents)}</td>
                                <td className="p-1.5">
                                  <select
                                    className="h-7 rounded border bg-transparent px-1 text-[11px]"
                                    defaultValue=""
                                    onChange={async (e) => {
                                      const lineId = e.target.value;
                                      if (!lineId) return;
                                      try {
                                        await api.post('/api/reconciliation', { action: 'match', accountId, statementLineId: s.id, bookLineId: lineId });
                                        toast.success('Matched.');
                                        void refresh();
                                      } catch (err) {
                                        toast.error(err instanceof Error ? err.message : 'Failed.');
                                      }
                                    }}
                                  >
                                    <option value="">match to…</option>
                                    {data.unmatchedBook.map((b) => (
                                      <option key={b.lineId} value={b.lineId}>
                                        {b.memo} {fmtMVR(b.inflow || b.outflow)}
                                      </option>
                                    ))}
                                  </select>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                    <div className="rounded-lg border p-2">
                      <p className="mb-2 text-xs font-semibold">Unmatched book entries</p>
                      <div className="max-h-72 overflow-y-auto sfg-scroll">
                        <table className="w-full text-xs">
                          <tbody>
                            {data.unmatchedBook.map((b) => (
                              <tr key={b.lineId} className="border-b">
                                <td className="p-1.5 tabular whitespace-nowrap">{fmtDate(b.date)}</td>
                                <td className="p-1.5">{b.memo}</td>
                                <td className="p-1.5 text-right tabular">{b.inflow ? `+${fmtMVR(b.inflow)}` : `−${fmtMVR(b.outflow)}`}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>

                  {data.statementLines.some((s) => s.matchedLineId) ? (
                    <details>
                      <summary className="cursor-pointer text-xs text-muted-foreground">All statement lines (matched shown with their book entry)</summary>
                      <div className="mt-2 max-h-64 overflow-y-auto sfg-scroll">
                        <table className="w-full text-xs">
                          <tbody>
                            {data.statementLines.map((s) => (
                              <tr key={s.id} className={cn('border-b', s.matchedLineId && 'opacity-60')}>
                                <td className="p-1.5 tabular">{fmtDate(s.date)}</td>
                                <td className="p-1.5">{s.description}</td>
                                <td className="p-1.5 text-right tabular">{fmtMVR(s.amountCents)}</td>
                                <td className="p-1.5">
                                  {s.matchedLineId ? (
                                    <span className="text-[color:var(--olive)]">matched</span>
                                  ) : (
                                    <button
                                      className="text-[11px] underline"
                                      onClick={async () => {
                                        await api.post('/api/reconciliation', { action: 'unmatch', statementLineId: s.id });
                                        void refresh();
                                      }}
                                    >
                                      unmatch
                                    </button>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </details>
                  ) : null}
                </>
              )}
            </>
          ) : null}
        </TabsContent>
        <TabsContent value="history" className="pt-3">
          {(data?.history ?? []).length === 0 ? (
            <EmptyState title="No reconciliations confirmed yet" />
          ) : (
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="p-2 font-medium">Period end</th>
                  <th className="p-2 text-right font-medium">Statement</th>
                  <th className="p-2 text-right font-medium">Book</th>
                  <th className="p-2 text-right font-medium">Difference</th>
                  <th className="p-2 font-medium">Notes</th>
                </tr>
              </thead>
              <tbody>
                {(data?.history ?? []).map((h) => (
                  <tr key={h.id} className="border-b">
                    <td className="p-2 tabular">{fmtDate(h.periodEnd)}</td>
                    <td className="p-2 text-right"><Money cents={h.statementCents} /></td>
                    <td className="p-2 text-right"><Money cents={h.bookCents} /></td>
                    <td className="p-2 text-right"><Money cents={h.differenceCents} colored /></td>
                    <td className="p-2 text-muted-foreground">{h.notes || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </TabsContent>
      </Tabs>

      {/* import dialog */}
      <Dialog open={importOpen} onOpenChange={setImportOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Import bank statement</DialogTitle>
            <p className="text-xs text-muted-foreground">CSV with columns: date, description (or details), amount (or deposit/withdrawal). Deposits positive, withdrawals negative (or in parentheses).</p>
          </DialogHeader>
          <Textarea rows={8} value={csv} onChange={(e) => setCsv(e.target.value)} placeholder={'date,description,amount\n2026-09-12,LOAN INST N MANIK,-1375.00\n2026-09-15,TRF NOONU VISTA,1000.00'} />
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={async () => {
                try {
                  const res = await api.post<{ imported: number }>('/api/reconciliation', { action: 'import', accountId, csv });
                  toast.success(`Imported ${res.imported} statement lines.`);
                  setCsv('');
                  setImportOpen(false);
                  void refresh();
                } catch (e) {
                  toast.error(e instanceof Error ? e.message : 'Import failed.');
                }
              }}
            >
              Import
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* confirm dialog */}
      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Confirm reconciliation</DialogTitle>
            <p className="text-xs text-muted-foreground">
              The difference is recorded exactly as it is — never forced to zero. A non-zero difference requires a reason.
            </p>
          </DialogHeader>
          <div className="space-y-2">
            <div className="grid gap-2 sm:grid-cols-2">
              <div>
                <FieldLabel>Period end</FieldLabel>
                <DateInput value={periodEnd} onChange={setPeriodEnd} />
              </div>
              <div>
                <FieldLabel>Statement closing balance</FieldLabel>
                <MoneyInput value={statementBalance} onChange={setStatementBalance} />
              </div>
            </div>
            <div className="rounded-lg border bg-muted/40 p-3 text-xs">
              <p className="flex justify-between"><span className="text-muted-foreground">Book balance</span><span className="tabular">{fmtMVR(bookBalance)}</span></p>
              <p className="flex justify-between font-semibold"><span className="text-muted-foreground">Difference</span><span className="tabular">{fmtMVR(difference)}</span></p>
            </div>
            <div>
              <FieldLabel hint={difference !== 0 ? 'Required when there is a difference.' : 'Optional.'}>Reason / notes</FieldLabel>
              <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. SMS fee not yet recorded in books" />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setConfirmOpen(false)}>Cancel</Button>
            <Button
              size="sm"
              onClick={async () => {
                try {
                  await api.post('/api/reconciliation', {
                    action: 'confirm',
                    accountId,
                    periodEnd,
                    statementCents: stmtEntered,
                    notes,
                  });
                  toast.success('Reconciliation confirmed and stored.');
                  setConfirmOpen(false);
                  void refresh();
                } catch (e) {
                  toast.error(e instanceof Error ? e.message : 'Confirmation failed.');
                }
              }}
            >
              Confirm
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </SectionCard>
  );
}
