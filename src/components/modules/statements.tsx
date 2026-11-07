'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { downloadXlsx, useApi } from '@/lib/api-client';
import { EmptyState, InlineSpinner, Money, SectionCard } from '@/components/shared';
import { fmtDate, resolvePreset } from '@/lib/dates';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { fmtMVR } from '@/lib/money';
import { useAppCtx } from '@/store/app-ctx';

// SFG — the eleven financial statements with periods and exports.

export function StatementsModule() {
  const ctx = useAppCtx((s) => s.ctx);
  const [preset, setPreset] = useState('this-year');
  const [tab, setTab] = useState('income');
  const accounts = ctx?.accounts ?? [];

  const { data: income } = useApi<{
    revenue: { code: string; name: string; amount: number }[]; totalRevenue: number;
    cogs: { code: string; name: string; amount: number }[]; totalCogs: number; grossProfit: number;
    expenses: { code: string; name: string; amount: number }[]; totalExpenses: number; netProfit: number;
    margins: { grossPct: number | null; netPct: number | null };
  }>(tab === 'income' ? `/api/statements?type=income&preset=${preset}` : null, [tab, preset]);

  const { data: balance } = useApi<{
    assets: { code: string; name: string; amount: number; contra?: boolean }[]; totalAssets: number;
    liabilities: { code: string; name: string; amount: number }[]; totalLiabilities: number;
    equity: { code: string; name: string; amount: number }[]; totalEquity: number; currentEarnings: number; check: number; balanced: boolean;
  }>(tab === 'balance' ? `/api/statements?type=balance&preset=${preset}` : null, [tab, preset]);

  const { data: cash } = useApi<{
    operating: { label: string; amount: number }[]; investing: { label: string; amount: number }[]; financing: { label: string; amount: number }[];
    opening: number; netChange: number; closing: number;
  }>(tab === 'cash-flow' ? `/api/statements?type=cash-flow&preset=${preset}` : null, [tab, preset]);

  const { data: equityStmt } = useApi<{ openingEquity: number; capitalContributions: number; drawings: number; netIncome: number; closingEquity: number }>(tab === 'equity' ? `/api/statements?type=equity&preset=${preset}` : null, [tab, preset]);

  const { data: ar } = useApi<{ byCustomer: { id: string; name: string; type: string; balanceCents: number }[]; openSales: { saleNo: string; customer: string; date: string; dueDate: string | null; total: number; open: number; overdue: boolean }[] }>(tab === 'ar' ? `/api/statements?type=ar&preset=${preset}` : null, [tab, preset]);
  const { data: ap } = useApi<{ bySupplier: { id: string; name: string; balanceCents: number }[]; openTransactions: { ref: string; supplier: string; date: string; description: string; amount: number; open: number }[] }>(tab === 'ap' ? `/api/statements?type=ap&preset=${preset}` : null, [tab, preset]);
  const { data: loansR } = useApi<{ rows: { loanNo: string; direction: string; counterparty: string; principalCents: number; paidPrincipalCents: number; remainingPrincipalCents: number; remainingInterestCents: number; status: string; installments: unknown[] }[] }>(tab === 'loans' ? `/api/statements?type=loans&preset=${preset}` : null, [tab, preset]);
  const { data: invR } = useApi<{ valuation: { speciesId: string; name: string; weightG: number; valueCents: number; avgCentsPerKg: number }[] }>(tab === 'inventory' ? `/api/statements?type=inventory&preset=${preset}` : null, [tab, preset]);
  const { data: assetsR } = useApi<{ rows: { id: string; name: string; costCents: number; accumDepCents: number; bookValueCents: number; status: string }[] }>(tab === 'assets' ? `/api/statements?type=assets&preset=${preset}` : null, [tab, preset]);
  const { data: fxPos, refresh: refreshFx } = useApi<{
    rateBp: number | null;
    banks: { bankAccountId: string; name: string; fcBalanceCents: number; bookBalanceCents: number; currentRateBp: number | null; currentMvrCents: number; unrealizedCents: number; lastEvalRef: string | null }[];
    receivables: { customerId: string; customerName: string; fcCents: number; bookCents: number }[];
    payables: { supplierId: string; supplierName: string; fcCents: number; bookCents: number }[];
    totals: { fcAssetsCents: number; fcLiabilitiesCents: number; unrealizedCents: number; arUnrealizedCents: number; apUnrealizedCents: number; lastArEvalRef: string | null; lastApEvalRef: string | null };
  }>(tab === 'fx' ? '/api/fx?view=position' : null, [tab]);

  const presetObj = resolvePreset(preset)!;
  const exportKind: Record<string, string> = {
    income: 'income', balance: 'balance-sheet', 'cash-flow': 'cash-flow', equity: 'equity', ar: 'ar', ap: 'ap', loans: 'loans', inventory: 'inventory', assets: 'inventory',
  };

  return (
    <div className="space-y-4">
      <SectionCard
        title="Financial statements"
        description={`Every statement reconciles with the general ledger. Period: ${presetObj.label}.`}
        action={
          <div className="flex flex-wrap gap-2">
            {['this-month', 'this-quarter', 'this-year', 'last-year', 'all'].map((p) => (
              <button
                key={p}
                onClick={() => setPreset(p)}
                className={`rounded-full border px-3 py-1 text-xs transition ${preset === p ? 'border-[color:var(--gold)] bg-[color:var(--gold-soft)]/60 font-medium' : 'hover:border-[color:var(--gold)]/50'}`}
              >
                {p.replace('-', ' ')}
              </button>
            ))}
            {exportKind[tab] ? (
              <Button size="sm" variant="outline" onClick={() => void downloadXlsx(exportKind[tab], { preset })}>
                Export XLSX
              </Button>
            ) : null}
          </div>
        }
      >
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className="w-full flex-wrap h-auto">
            {[
              ['income', 'Income'], ['balance', 'Balance sheet'], ['cash-flow', 'Cash flow'], ['equity', 'Equity'],
              ['ar', 'Receivables'], ['ap', 'Payables'], ['loans', 'Loans'], ['inventory', 'Inventory'], ['assets', 'Assets'],
              ['fx', 'FX position'],
            ].map(([v, l]) => (
              <TabsTrigger key={v} value={v} className="text-xs">{l}</TabsTrigger>
            ))}
          </TabsList>

          <TabsContent value="income" className="pt-3">
            {!income ? <InlineSpinner /> : (
              <div className="space-y-1 text-sm">
                {income.revenue.map((r) => (
                  <p key={r.code} className="flex justify-between text-xs"><span className="text-muted-foreground">{r.name}</span><Money cents={r.amount} /></p>
                ))}
                <p className="flex justify-between border-t pt-1 font-semibold"><span>Total revenue</span><Money cents={income.totalRevenue} /></p>
                {income.cogs.map((r) => (
                  <p key={r.code} className="flex justify-between text-xs"><span className="text-muted-foreground">{r.name}</span><Money cents={r.amount} /></p>
                ))}
                <p className="flex justify-between font-semibold"><span>Gross profit</span><Money cents={income.grossProfit} /></p>
                {income.expenses.map((r) => (
                  <p key={r.code} className="flex justify-between text-xs"><span className="text-muted-foreground">{r.name}</span><Money cents={r.amount} /></p>
                ))}
                <p className="flex justify-between border-t pt-1 font-semibold"><span>Total expenses</span><Money cents={income.totalExpenses} /></p>
                <p className={`flex justify-between rounded-lg border p-2 font-bold ${income.netProfit >= 0 ? 'border-[color:var(--olive)]/50 bg-[color:var(--olive-soft)]/40' : 'border-destructive/50 bg-destructive/5'}`}>
                  <span>NET PROFIT</span><Money cents={income.netProfit} />
                </p>
                <p className="text-xs text-muted-foreground">
                  Gross margin {income.margins.grossPct ? income.margins.grossPct.toFixed(1) : '—'}% · net margin {income.margins.netPct ? income.margins.netPct.toFixed(1) : '—'}%
                </p>
              </div>
            )}
          </TabsContent>

          <TabsContent value="balance" className="pt-3">
            {!balance ? <InlineSpinner /> : (
              <div className="space-y-1 text-sm">
                {balance.assets.map((a) => (
                  <p key={a.code} className="flex justify-between text-xs"><span className={a.contra ? 'text-muted-foreground' : ''}>{a.name}{a.contra ? ' (contra)' : ''}</span><Money cents={a.amount} /></p>
                ))}
                <p className="flex justify-between border-t pt-1 font-semibold"><span>Total assets</span><Money cents={balance.totalAssets} /></p>
                {balance.liabilities.map((l) => (
                  <p key={l.code} className="flex justify-between text-xs"><span className="text-muted-foreground">{l.name}</span><Money cents={l.amount} /></p>
                ))}
                <p className="flex justify-between border-t pt-1 font-semibold"><span>Total liabilities</span><Money cents={balance.totalLiabilities} /></p>
                {balance.equity.map((e) => (
                  <p key={e.code} className="flex justify-between text-xs"><span className="text-muted-foreground">{e.name}</span><Money cents={e.amount} /></p>
                ))}
                <p className="flex justify-between text-xs"><span className="text-muted-foreground">Current period result</span><Money cents={balance.currentEarnings} /></p>
                <p className="flex justify-between border-t pt-1 font-semibold"><span>Total equity</span><Money cents={balance.totalEquity} /></p>
                <p className={`flex justify-between rounded-lg border p-2 text-xs ${balance.balanced ? 'border-[color:var(--olive)]/50 bg-[color:var(--olive-soft)]/40' : 'border-destructive/50 bg-destructive/5'}`}>
                  <span>Assets − liabilities − equity</span><Money cents={balance.check} /> {balance.balanced ? '✓ balanced' : '✗ OUT OF BALANCE'}
                </p>
              </div>
            )}
          </TabsContent>

          <TabsContent value="cash-flow" className="pt-3">
            {!cash ? <InlineSpinner /> : (
              <div className="space-y-2 text-sm">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Operating</p>
                {cash.operating.map((o, i) => (
                  <p key={i} className="flex justify-between text-xs"><span className="text-muted-foreground">{o.label}</span><Money cents={o.amount} /></p>
                ))}
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Investing</p>
                {cash.investing.length === 0 ? <p className="text-xs text-muted-foreground">—</p> : cash.investing.map((o, i) => (
                  <p key={i} className="flex justify-between text-xs"><span className="text-muted-foreground">{o.label}</span><Money cents={o.amount} /></p>
                ))}
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Financing</p>
                {cash.financing.length === 0 ? <p className="text-xs text-muted-foreground">—</p> : cash.financing.map((o, i) => (
                  <p key={i} className="flex justify-between text-xs"><span className="text-muted-foreground">{o.label}</span><Money cents={o.amount} /></p>
                ))}
                <div className="border-t pt-2">
                  <p className="flex justify-between text-xs"><span className="text-muted-foreground">Opening cash</span><Money cents={cash.opening} /></p>
                  <p className="flex justify-between text-xs"><span className="text-muted-foreground">Net change</span><Money cents={cash.netChange} /></p>
                  <p className="flex justify-between font-semibold"><span>Closing cash</span><Money cents={cash.closing} /></p>
                </div>
              </div>
            )}
          </TabsContent>

          <TabsContent value="equity" className="pt-3">
            {!equityStmt ? <InlineSpinner /> : (
              <div className="space-y-1 text-sm">
                <p className="flex justify-between text-xs"><span className="text-muted-foreground">Opening equity</span><Money cents={equityStmt.openingEquity} /></p>
                <p className="flex justify-between text-xs"><span className="text-muted-foreground">Capital contributions</span><Money cents={equityStmt.capitalContributions} /></p>
                <p className="flex justify-between text-xs"><span className="text-muted-foreground">Drawings</span><Money cents={-equityStmt.drawings} /></p>
                <p className="flex justify-between text-xs"><span className="text-muted-foreground">Net income</span><Money cents={equityStmt.netIncome} /></p>
                <p className="flex justify-between border-t pt-1 font-semibold"><span>Closing equity</span><Money cents={equityStmt.closingEquity} /></p>
              </div>
            )}
          </TabsContent>

          <TabsContent value="ar" className="pt-3">
            {!ar ? <InlineSpinner /> : (
              <>
                <p className="mb-2 text-xs font-semibold">By customer</p>
                {ar.byCustomer.length === 0 ? <EmptyState title="Nothing owed to SFG" /> : ar.byCustomer.map((c) => (
                  <p key={c.id} className="flex justify-between text-xs"><span>{c.name} <span className="text-muted-foreground">({c.type.toLowerCase()})</span></span><Money cents={c.balanceCents} /></p>
                ))}
                <p className="mb-2 mt-4 text-xs font-semibold">Open credit sales</p>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b text-left text-muted-foreground">
                        <th className="p-2 font-medium">Sale</th><th className="p-2 font-medium">Customer</th><th className="p-2 font-medium">Due</th>
                        <th className="p-2 text-right font-medium">Total</th><th className="p-2 text-right font-medium">Open</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ar.openSales.map((s) => (
                        <tr key={s.saleNo} className="border-b">
                          <td className="p-2">{s.saleNo}</td>
                          <td className="p-2">{s.customer}</td>
                          <td className="p-2 tabular">{s.dueDate ? fmtDate(s.dueDate) : '—'}{s.overdue ? ' ⚠' : ''}</td>
                          <td className="p-2 text-right"><Money cents={s.total} /></td>
                          <td className="p-2 text-right"><Money cents={s.open} colored /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </TabsContent>

          <TabsContent value="ap" className="pt-3">
            {!ap ? <InlineSpinner /> : (
              <>
                <p className="mb-2 text-xs font-semibold">By supplier</p>
                {ap.bySupplier.length === 0 ? <EmptyState title="SFG owes nothing" /> : ap.bySupplier.map((x) => (
                  <p key={x.id} className="flex justify-between text-xs"><span>{x.name}</span><Money cents={x.balanceCents} /></p>
                ))}
                <p className="mb-2 mt-4 text-xs font-semibold">Open credit transactions</p>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b text-left text-muted-foreground">
                        <th className="p-2 font-medium">Ref</th><th className="p-2 font-medium">Supplier</th><th className="p-2 font-medium">Description</th>
                        <th className="p-2 text-right font-medium">Amount</th><th className="p-2 text-right font-medium">Open</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ap.openTransactions.map((t) => (
                        <tr key={t.ref} className="border-b">
                          <td className="p-2">{t.ref}</td>
                          <td className="p-2">{t.supplier}</td>
                          <td className="p-2 max-w-64 truncate">{t.description}</td>
                          <td className="p-2 text-right"><Money cents={t.amount} /></td>
                          <td className="p-2 text-right"><Money cents={t.open} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </TabsContent>

          <TabsContent value="loans" className="pt-3">
            {!loansR ? <InlineSpinner /> : loansR.rows.length === 0 ? <EmptyState title="No loans" /> : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b text-left text-muted-foreground">
                      <th className="p-2 font-medium">Loan</th><th className="p-2 font-medium">Counterparty</th><th className="p-2 font-medium">Direction</th>
                      <th className="p-2 text-right font-medium">Principal</th><th className="p-2 text-right font-medium">Repaid</th>
                      <th className="p-2 text-right font-medium">Outstanding</th><th className="p-2 font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {loansR.rows.map((l) => (
                      <tr key={l.loanNo} className="border-b">
                        <td className="p-2">{l.loanNo}</td>
                        <td className="p-2">{l.counterparty}</td>
                        <td className="p-2">{l.direction === 'PAYABLE' ? 'SFG owes' : 'owed to SFG'}</td>
                        <td className="p-2 text-right"><Money cents={l.principalCents} /></td>
                        <td className="p-2 text-right"><Money cents={l.paidPrincipalCents} /></td>
                        <td className="p-2 text-right"><Money cents={l.remainingPrincipalCents} colored /></td>
                        <td className="p-2">{l.status.toLowerCase()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </TabsContent>

          <TabsContent value="inventory" className="pt-3">
            {!invR ? <InlineSpinner /> : invR.valuation.length === 0 ? <EmptyState title="No stock on hand" /> : (
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="p-2 font-medium">Species</th><th className="p-2 text-right font-medium">Weight</th>
                    <th className="p-2 text-right font-medium">Avg cost</th><th className="p-2 text-right font-medium">Value</th>
                  </tr>
                </thead>
                <tbody>
                  {invR.valuation.map((v) => (
                    <tr key={v.speciesId} className="border-b">
                      <td className="p-2">{v.name}</td>
                      <td className="p-2 text-right tabular">{(v.weightG / 1000).toFixed(1)} kg</td>
                      <td className="p-2 text-right tabular">{fmtMVR(v.avgCentsPerKg)}/kg</td>
                      <td className="p-2 text-right"><Money cents={v.valueCents} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </TabsContent>

          <TabsContent value="assets" className="pt-3">
            {!assetsR ? <InlineSpinner /> : assetsR.rows.length === 0 ? <EmptyState title="No assets" /> : (
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="p-2 font-medium">Asset</th><th className="p-2 text-right font-medium">Cost</th>
                    <th className="p-2 text-right font-medium">Accum. dep.</th><th className="p-2 text-right font-medium">Book value</th>
                  </tr>
                </thead>
                <tbody>
                  {assetsR.rows.map((a) => (
                    <tr key={a.id} className="border-b">
                      <td className="p-2">{a.name}</td>
                      <td className="p-2 text-right"><Money cents={a.costCents} /></td>
                      <td className="p-2 text-right"><Money cents={a.accumDepCents} /></td>
                      <td className="p-2 text-right"><Money cents={a.bookValueCents} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </TabsContent>

          <TabsContent value="fx" className="pt-3 space-y-3">
            {!fxPos ? <InlineSpinner /> : (
              <div className="space-y-3 text-sm">
                <p className="text-xs text-muted-foreground">
                  Latest USD rate: {fxPos.rateBp ? `${(fxPos.rateBp / 10000).toFixed(4)} MVR per USD` : 'none recorded (Settings → Exchange rates)'}.
                  Realized FX gains/losses post automatically when USD receivables/payables are settled. USD bank accounts and open USD receivables/payables can each be revalued to the latest rate (account 4211, reverse-previous — a later settlement withdraws its own revaluation first, so nothing is ever counted twice).
                </p>
                <div>
                  <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">USD bank accounts</p>
                  {fxPos.banks.length === 0 ? (
                    <p className="text-xs text-muted-foreground">No USD accounts. Create one in Banking (currency: USD).</p>
                  ) : (
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b text-left text-muted-foreground">
                          <th className="p-2 font-medium">Account</th>
                          <th className="p-2 text-right font-medium">USD held</th>
                          <th className="p-2 text-right font-medium">Book (MVR)</th>
                          <th className="p-2 text-right font-medium">At latest rate</th>
                          <th className="p-2 text-right font-medium">Unrealized</th>
                          <th className="p-2 font-medium"></th>
                        </tr>
                      </thead>
                      <tbody>
                        {fxPos.banks.map((b) => (
                          <tr key={b.bankAccountId} className="border-b">
                            <td className="p-2">{b.name}{b.lastEvalRef ? <span className="ml-1 text-[10px] text-muted-foreground">(last eval {b.lastEvalRef})</span> : null}</td>
                            <td className="p-2 text-right tabular">${(b.fcBalanceCents / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}</td>
                            <td className="p-2 text-right tabular">{fmtMVR(b.bookBalanceCents)}</td>
                            <td className="p-2 text-right tabular">{fmtMVR(b.currentMvrCents)}</td>
                            <td className={`p-2 text-right tabular font-semibold ${b.unrealizedCents < 0 ? 'text-destructive' : 'text-[color:var(--olive)]'}`}>{fmtMVR(b.unrealizedCents, { sign: true })}</td>
                            <td className="p-2 text-right">
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={async () => {
                                  try {
                                    const res = await (await import('@/lib/api-client')).api.post<{ journalRef: string | null; deltaCents: number; note?: string }>('/api/fx', { action: 'revalue', bankAccountId: b.bankAccountId });
                                    if (res.journalRef) toast.success(`Revaluation ${res.journalRef} posted (${fmtMVR(res.deltaCents, { sign: true })}).`);
                                    else toast.info(res.note ?? 'Book value already matches the current rate.');
                                    void refreshFx();
                                  } catch (e) {
                                    toast.error(e instanceof Error ? e.message : 'Revaluation failed.');
                                  }
                                }}
                              >
                                Revalue
                              </Button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Open USD receivables</p>
                    {fxPos.receivables.length === 0 ? <p className="text-xs text-muted-foreground">None open.</p> : fxPos.receivables.map((r) => (
                      <p key={r.customerId} className="flex justify-between text-xs">
                        <span>${(r.fcCents / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })} — {r.customerName}</span>
                        <span className="tabular text-muted-foreground">book {fmtMVR(r.bookCents)}</span>
                      </p>
                    ))}
                    <p className="mt-1 text-xs text-muted-foreground">
                      Unrealized at the latest rate:{' '}
                      <span className={`font-semibold tabular ${fxPos.totals.arUnrealizedCents < 0 ? 'text-destructive' : 'text-[color:var(--olive)]'}`}>{fmtMVR(fxPos.totals.arUnrealizedCents, { sign: true })}</span>
                      {fxPos.totals.lastArEvalRef ? <span className="ml-1 text-[10px]">(last eval {fxPos.totals.lastArEvalRef})</span> : null}
                    </p>
                  </div>
                  <div>
                    <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Open USD payables</p>
                    {fxPos.payables.length === 0 ? <p className="text-xs text-muted-foreground">None open.</p> : fxPos.payables.map((p) => (
                      <p key={p.supplierId} className="flex justify-between text-xs">
                        <span>${(p.fcCents / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })} — {p.supplierName}</span>
                        <span className="tabular text-muted-foreground">book {fmtMVR(p.bookCents)}</span>
                      </p>
                    ))}
                    <p className="mt-1 text-xs text-muted-foreground">
                      Unrealized at the latest rate:{' '}
                      <span className={`font-semibold tabular ${fxPos.totals.apUnrealizedCents < 0 ? 'text-destructive' : 'text-[color:var(--olive)]'}`}>{fmtMVR(fxPos.totals.apUnrealizedCents, { sign: true })}</span>
                      {fxPos.totals.lastApEvalRef ? <span className="ml-1 text-[10px]">(last eval {fxPos.totals.lastApEvalRef})</span> : null}
                    </p>
                  </div>
                </div>
                <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
                  <p className="text-xs text-muted-foreground">
                    Revalue open USD receivables &amp; payables to the latest rate (4211 unrealized FX). Reverse-previous: re-running replaces the earlier revaluation; settling a customer/supplier withdraws it first.
                  </p>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={async () => {
                      try {
                        const res = await (await import('@/lib/api-client')).api.post<{
                          rateBp: number;
                          ar: { journalRef: string | null; deltaCents: number; note?: string };
                          ap: { journalRef: string | null; deltaCents: number; note?: string };
                        }>('/api/fx', { action: 'revalueArAp' });
                        const parts: string[] = [];
                        if (res.ar.journalRef) parts.push(`AR ${res.ar.journalRef} (${fmtMVR(res.ar.deltaCents, { sign: true })})`);
                        else if (res.ar.note) parts.push(`AR: ${res.ar.note}`);
                        if (res.ap.journalRef) parts.push(`AP ${res.ap.journalRef} (${fmtMVR(res.ap.deltaCents, { sign: true })})`);
                        else if (res.ap.note) parts.push(`AP: ${res.ap.note}`);
                        toast.success(parts.join(' · ') || 'Nothing to revalue.');
                        void refreshFx();
                      } catch (e) {
                        toast.error(e instanceof Error ? e.message : 'AR/AP revaluation failed.');
                      }
                    }}
                  >
                    Revalue AR/AP
                  </Button>
                </div>
              </div>
            )}
          </TabsContent>
        </Tabs>
      </SectionCard>
      <p className="hidden">{accounts.length}</p>
    </div>
  );
}
