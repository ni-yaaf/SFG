'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { api, downloadCsv, useApi } from '@/lib/api-client';
import { ConfirmButton, EmptyState, InlineSpinner, Money, SectionCard, StatusBadge } from '@/components/shared';
import { fmtDate, fmtDateTime } from '@/lib/dates';
import { useAppCtx } from '@/store/app-ctx';
import { TX_TYPE_LABELS } from '@/lib/types';
import { fmtMVR } from '@/lib/money';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';

// SFG — central transaction register: search, filter, review drafts, reverse
// posted entries, import CSV (with duplicate detection), export CSV.

interface TxRow {
  id: string;
  ref: string;
  date: string;
  type: string;
  amountCents: number;
  currency: string;
  fcAmountCents: number | null;
  fxRateBp: number | null;
  description: string;
  method: string | null;
  status: string;
  divisionId: string | null;
  divisionScope: string;
  customerId: string | null;
  supplierId: string | null;
  loanId: string | null;
  externalRef: string | null;
  requiresDoc: boolean;
}

export function TransactionsModule({ params }: { params?: Record<string, unknown> }) {
  const ctx = useAppCtx((s) => s.ctx);
  const [q, setQ] = useState('');
  const [type, setType] = useState('');
  const [status, setStatus] = useState('');
  const [divisionId, setDivisionId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string | null>(() => (typeof params?.openId === 'string' ? params.openId : null));
  const [importOpen, setImportOpen] = useState(false);
  const [csv, setCsv] = useState('');

  useEffect(() => {
    if (typeof params?.openId === 'string' && params.openId) {
      setSelected(params.openId);
    }
  }, [params?.openId]);

  const query = new URLSearchParams({ page: String(page), pageSize: '50' });
  if (q) query.set('q', q);
  if (type) query.set('type', type);
  if (status) query.set('status', status);
  if (divisionId) query.set('divisionId', divisionId);
  if (from) query.set('from', from);
  if (to) query.set('to', to);
  const { data, loading, refresh } = useApi<{
    rows: TxRow[];
    total: number;
    page: number;
    pageSize: number;
    duplicateOf: Record<string, string>;
  }>(`/api/transactions?${query.toString()}`, [q, type, status, divisionId, from, to, page]);

  const { data: detail, refresh: refreshDetail } = useApi<{
    transaction: TxRow & { reversedAt: string | null; reversedById: string | null; reversalOfId: string | null };
    journal: { ref: string; date: string; memo: string; lines: { accountCode: string; accountName: string; debitCents: number; creditCents: number; memo: string }[] } | null;
    documents: { id: string; filename: string; category: string }[];
    history: { reversalOf: { ref: string; date: string; description: string } | null; reversedBy: { ref: string; date: string; description: string } | null };
  }>(selected ? `/api/transactions/${selected}` : null, [selected]);

  const divisions = ctx?.divisions ?? [];
  const types = Object.entries(TX_TYPE_LABELS);
  const hasFilters = Boolean(q || type || status || divisionId || from || to);

  return (
    <div className="space-y-4">
      <SectionCard
        title="Transaction register"
        description="Every record ever posted or drafted. Posted entries are immutable — corrections happen through linked reversals."
        action={
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => setImportOpen(true)}>Import CSV</Button>
            <Button
              variant="outline"
              size="sm"
              onClick={async () => {
                try {
                  const expQ = new URLSearchParams(query);
                  expQ.set('page', '1');
                  expQ.set('export', '1');
                  const res = await api.get<{ rows: TxRow[] }>(`/api/transactions?${expQ.toString()}`);
                  downloadCsv(
                    'SFG-transactions',
                    ['Date', 'Ref', 'Type', 'Description', 'Method', 'Amount', 'Status'],
                    res.rows.map((t) => [t.date.slice(0, 10), t.ref, t.type, t.description, t.method ?? '', (t.amountCents / 100).toFixed(2), t.status])
                  );
                } catch (e) {
                  toast.error(e instanceof Error ? e.message : 'Export failed.');
                }
              }}
            >
              Export CSV
            </Button>
          </div>
        }
      >
        <div className="mb-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <Input placeholder="Search description, reference…" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
          <select className="h-9 rounded-md border bg-transparent px-2 text-sm" value={type} onChange={(e) => { setType(e.target.value); setPage(1); }}>
            <option value="">All types</option>
            {types.map(([v, l]) => (
              <option key={v} value={v}>{l}</option>
            ))}
          </select>
          <select className="h-9 rounded-md border bg-transparent px-2 text-sm" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
            <option value="">All statuses</option>
            <option value="POSTED">Posted</option>
            <option value="DRAFT">Draft</option>
            <option value="REVERSED">Reversed</option>
          </select>
          <select className="h-9 rounded-md border bg-transparent px-2 text-sm" value={divisionId} onChange={(e) => { setDivisionId(e.target.value); setPage(1); }}>
            <option value="">All divisions</option>
            {divisions.map((d) => (
              <option key={d.id} value={d.id}>{d.name}</option>
            ))}
          </select>
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] text-muted-foreground">From</span>
            <Input type="date" value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} />
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] text-muted-foreground">To</span>
            <Input type="date" value={to} onChange={(e) => { setTo(e.target.value); setPage(1); }} />
          </div>
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span className="tabular">{data ? `${data.total} matching` : ''}</span>
            {hasFilters ? (
              <button
                className="underline"
                onClick={() => {
                  setQ('');
                  setType('');
                  setStatus('');
                  setDivisionId('');
                  setFrom('');
                  setTo('');
                  setPage(1);
                }}
              >
                Clear
              </button>
            ) : null}
          </div>
          <div className="flex items-center justify-end gap-1">
            <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>←</Button>
            <span className="px-1 text-xs text-muted-foreground tabular">{data ? `${data.page}/${Math.max(1, Math.ceil(data.total / data.pageSize))}` : '…'}</span>
            <Button variant="outline" size="sm" disabled={!data || page >= Math.ceil(data.total / data.pageSize)} onClick={() => setPage(page + 1)}>→</Button>
          </div>
        </div>

        {loading && !data ? (
          <InlineSpinner />
        ) : (data?.rows ?? []).length === 0 ? (
          <EmptyState title="No transactions match" hint="Adjust the filters, or record your first entry in Daily Entry." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="p-2 font-medium">Date</th>
                  <th className="p-2 font-medium">Ref</th>
                  <th className="p-2 font-medium">Type</th>
                  <th className="p-2 font-medium">Description</th>
                  <th className="p-2 font-medium">Method</th>
                  <th className="p-2 text-right font-medium">Amount</th>
                  <th className="p-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {(data?.rows ?? []).map((t) => (
                  <tr key={t.id} className="border-b transition hover:bg-accent">
                    <td className="p-2 tabular whitespace-nowrap">{fmtDate(t.date)}</td>
                    <td className="p-2"><button className="underline decoration-dotted" onClick={() => setSelected(t.id)}>{t.ref}</button></td>
                    <td className="p-2">{TX_TYPE_LABELS[t.type] ?? t.type}</td>
                    <td className="p-2 max-w-72">
                      <p className="truncate">{t.description}</p>
                      {(data?.duplicateOf?.[t.id]) ? (
                        <p className="text-[10px] text-destructive">possible duplicate of {data?.duplicateOf?.[t.id]}</p>
                      ) : null}
                    </td>
                    <td className="p-2">{t.method ?? '—'}</td>
                    <td className="p-2 text-right">
                      <Money cents={t.amountCents} />
                      {t.currency === 'USD' && t.fcAmountCents != null ? (
                        <p className="text-[10px] text-muted-foreground">${(t.fcAmountCents / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}{t.fxRateBp ? ` @ ${(t.fxRateBp / 10000).toFixed(4)}` : ''}</p>
                      ) : null}
                    </td>
                    <td className="p-2"><StatusBadge status={t.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      {/* detail dialog */}
      <Dialog open={!!selected} onOpenChange={(o) => !o && setSelected(null)}>
        <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto sfg-scroll">
          {detail ? (
            <>
              <DialogHeader>
                <DialogTitle className="flex flex-wrap items-center gap-2">
                  {detail.transaction.ref}
                  <StatusBadge status={detail.transaction.status} />
                  <span className="text-xs font-normal text-muted-foreground">{TX_TYPE_LABELS[detail.transaction.type] ?? detail.transaction.type}</span>
                </DialogTitle>
                <p className="text-xs text-muted-foreground">
                  {fmtDateTime(detail.transaction.date)} · {detail.transaction.description}
                </p>
              </DialogHeader>
              <Tabs defaultValue="journal">
                <TabsList>
                  <TabsTrigger value="journal">Journal entry</TabsTrigger>
                  <TabsTrigger value="history">History</TabsTrigger>
                  <TabsTrigger value="docs">Documents</TabsTrigger>
                </TabsList>
                <TabsContent value="journal" className="pt-3">
                  {detail.journal ? (
                    <div className="space-y-1">
                      <p className="text-xs text-muted-foreground">{detail.journal.ref} — {detail.journal.memo}</p>
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="border-b text-left text-muted-foreground">
                            <th className="p-2 font-medium">Account</th>
                            <th className="p-2 font-medium">Memo</th>
                            <th className="p-2 text-right font-medium">Debit</th>
                            <th className="p-2 text-right font-medium">Credit</th>
                          </tr>
                        </thead>
                        <tbody>
                          {detail.journal.lines.map((l, i) => (
                            <tr key={i} className="border-b">
                              <td className="p-2">{l.accountCode} — {l.accountName}</td>
                              <td className="p-2 text-muted-foreground">{l.memo}</td>
                              <td className="p-2 text-right tabular">{l.debitCents ? fmtMVR(l.debitCents) : ''}</td>
                              <td className="p-2 text-right tabular">{l.creditCents ? fmtMVR(l.creditCents) : ''}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">No journal entry yet — this is a draft. Post it to generate the entry.</p>
                  )}
                </TabsContent>
                <TabsContent value="history" className="pt-3 text-xs space-y-2">
                  <p>Status: <StatusBadge status={detail.transaction.status} /></p>
                  {detail.history.reversalOf ? <p>Reversal of {detail.history.reversalOf.ref} ({fmtDate(detail.history.reversalOf.date)}).</p> : null}
                  {detail.history.reversedBy ? <p className="text-destructive">Reversed by {detail.history.reversedBy.ref} — the pair nets to zero in the ledger.</p> : null}
                  {detail.transaction.status === 'DRAFT' ? (
                    <p className="text-muted-foreground">Draft created {fmtDateTime(detail.transaction.date)}. Post it to create the journal entry, or discard it.</p>
                  ) : null}
                  <div className="flex flex-wrap gap-2 pt-2">
                    {detail.transaction.status === 'DRAFT' ? (
                      <>
                        <Button
                          size="sm"
                          onClick={async () => {
                            try {
                              await api.patch('/api/daily-entry', { action: 'post', id: detail.transaction.id });
                              toast.success('Draft posted.');
                              void refresh();
                              void refreshDetail();
                            } catch (e) {
                              toast.error(e instanceof Error ? e.message : 'Failed.');
                            }
                          }}
                        >
                          Post now
                        </Button>
                        <ConfirmButton
                          label="Discard draft"
                          title="Discard this draft?"
                          description="The draft and its payload are removed. Nothing was ever posted, so the ledger is unaffected."
                          confirmLabel="Discard"
                          variant="outline"
                          onConfirm={async () => {
                            await api.patch('/api/daily-entry', { action: 'discard', id: detail.transaction.id });
                            toast.info('Draft discarded.');
                            setSelected(null);
                            void refresh();
                          }}
                        />
                      </>
                    ) : null}
                    {detail.transaction.status === 'POSTED' ? (
                      <ConfirmButton
                        label="Reverse entry"
                        title={`Reverse ${detail.transaction.ref}?`}
                        description="A mirrored journal entry is created and linked. The original stays in history. Guardrails block reversals that would corrupt balances (e.g. stock already sold, payments received)."
                        confirmLabel="Reverse"
                        onConfirm={async () => {
                          await api.patch('/api/daily-entry', { action: 'reverse', id: detail.transaction.id });
                          toast.success('Reversal posted — the pair nets to zero.');
                          void refresh();
                          void refreshDetail();
                        }}
                      />
                    ) : null}
                  </div>
                </TabsContent>
                <TabsContent value="docs" className="pt-3 text-xs">
                  {detail.documents.length === 0 ? (
                    <p className="text-muted-foreground">
                      No documents attached.{detail.transaction.requiresDoc ? ' This entry normally requires a receipt — attach one in the Documents module.' : ''}
                    </p>
                  ) : (
                    <ul className="space-y-1">
                      {detail.documents.map((d) => (
                        <li key={d.id}>
                          <a className="underline" href={`/api/documents/${d.id}`} target="_blank" rel="noreferrer">{d.filename}</a> — {d.category}
                        </li>
                      ))}
                    </ul>
                  )}
                </TabsContent>
              </Tabs>
            </>
          ) : (
            <InlineSpinner />
          )}
        </DialogContent>
      </Dialog>

      {/* import dialog */}
      <Dialog open={importOpen} onOpenChange={setImportOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Import transactions (CSV)</DialogTitle>
            <p className="text-xs text-muted-foreground">
              Columns: <code>date</code>, <code>amount</code>, <code>type</code> (income/expense), <code>category</code> (matches an account name or code), <code>description</code>, <code>method</code> (account name). Possible duplicates within 7 days are skipped and reported.
            </p>
          </DialogHeader>
          <Textarea rows={8} value={csv} onChange={(e) => setCsv(e.target.value)} placeholder={'date,amount,type,category,description,method\n2026-11-01,350.00,expense,Electricity,Shed electricity,BML — Main Account'} />
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setImportOpen(false)}>Cancel</Button>
            <Button
              size="sm"
              onClick={async () => {
                try {
                  const res = await api.post<{ imported: number; skipped: number; results: { row: number; ref?: string; error?: string }[] }>('/api/transactions', { csv });
                  toast.success(`Imported ${res.imported}, skipped ${res.skipped}.`);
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
    </div>
  );
}
