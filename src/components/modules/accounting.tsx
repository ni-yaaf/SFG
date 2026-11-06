'use client';

import { useState } from 'react';
import { downloadXlsx, useApi } from '@/lib/api-client';
import { EmptyState, InlineSpinner, Money, SectionCard } from '@/components/shared';
import { useAppCtx } from '@/store/app-ctx';
import { OptionsSelect } from '@/components/shared';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { fmtMVR } from '@/lib/money';

// SFG — accounting: chart of accounts, trial balance, general ledger.

export function AccountingModule() {
  const ctx = useAppCtx((s) => s.ctx);
  const [view, setView] = useState('coa');
  const [accountId, setAccountId] = useState('');
  const [glFrom, setGlFrom] = useState('');
  const [glTo, setGlTo] = useState('');

  const { data: coa } = useApi<{ rows: { id: string; code: string; name: string; type: string; category: string; debitCents: number; creditCents: number; balanceCents: number }[] }>(view === 'coa' ? '/api/accounting?view=coa' : null, [view]);
  const { data: tb } = useApi<{ rows: { code: string; name: string; type: string; debit: number; credit: number; balance: number }[]; totalDebit: number; totalCredit: number; balanced: boolean }>(view === 'trial-balance' ? '/api/accounting?view=trial-balance' : null, [view]);
  const { data: gl } = useApi<{ account: { code: string; name: string }; opening: number; rows: { date: string; ref: string; memo: string; debit: number; credit: number; balance: number }[]; closing: number }>(
    view === 'ledger' && accountId ? `/api/accounting?view=ledger&accountId=${accountId}${glFrom ? `&from=${glFrom}` : ''}${glTo ? `&to=${glTo}` : ''}` : null,
    [view, accountId, glFrom, glTo]
  );

  return (
    <div className="space-y-4">
      <SectionCard
        title="Accounting"
        description="The chart of accounts, trial balance and general ledger — all derived from posted journal entries only."
        action={
          <div className="flex gap-2">
            {view === 'trial-balance' ? (
              <Button variant="outline" size="sm" onClick={() => void downloadXlsx('trial-balance', { preset: 'all' })}>Export XLSX</Button>
            ) : null}
            {view === 'ledger' && accountId ? (
              <Button variant="outline" size="sm" onClick={() => void downloadXlsx('gl', { accountId, from: glFrom || undefined, to: glTo || undefined })}>Export XLSX</Button>
            ) : null}
          </div>
        }
      >
        <Tabs value={view} onValueChange={setView}>
          <TabsList className="w-full">
            <TabsTrigger value="coa" className="flex-1">Chart of accounts</TabsTrigger>
            <TabsTrigger value="trial-balance" className="flex-1">Trial balance</TabsTrigger>
            <TabsTrigger value="ledger" className="flex-1">General ledger</TabsTrigger>
          </TabsList>

          <TabsContent value="coa" className="pt-3">
            {!coa ? <InlineSpinner /> : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b text-left text-muted-foreground">
                      <th className="p-2 font-medium">Code</th>
                      <th className="p-2 font-medium">Account</th>
                      <th className="p-2 font-medium">Type</th>
                      <th className="p-2 text-right font-medium">Debits</th>
                      <th className="p-2 text-right font-medium">Credits</th>
                      <th className="p-2 text-right font-medium">Balance</th>
                    </tr>
                  </thead>
                  <tbody>
                    {coa.rows.map((a) => (
                      <tr key={a.id} className="border-b">
                        <td className="p-2 tabular">{a.code}</td>
                        <td className="p-2">{a.name}</td>
                        <td className="p-2 text-muted-foreground">{a.type}</td>
                        <td className="p-2 text-right tabular">{a.debitCents ? fmtMVR(a.debitCents) : '—'}</td>
                        <td className="p-2 text-right tabular">{a.creditCents ? fmtMVR(a.creditCents) : '—'}</td>
                        <td className="p-2 text-right tabular font-medium">{a.balanceCents ? fmtMVR(a.balanceCents) : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </TabsContent>

          <TabsContent value="trial-balance" className="pt-3">
            {!tb ? <InlineSpinner /> : (
              <>
                <p className={`mb-2 rounded-lg border p-2 text-xs ${tb.balanced ? 'border-[color:var(--olive)]/50 bg-[color:var(--olive-soft)]/40' : 'border-destructive/50 bg-destructive/5'}`}>
                  {tb.balanced
                    ? `Balanced — total debits equal total credits (MVR ${(tb.totalDebit / 100).toFixed(2)}).`
                    : 'OUT OF BALANCE — this must never happen. Run the self-test in Settings and contact support.'}
                </p>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b text-left text-muted-foreground">
                        <th className="p-2 font-medium">Code</th>
                        <th className="p-2 font-medium">Account</th>
                        <th className="p-2 text-right font-medium">Debit</th>
                        <th className="p-2 text-right font-medium">Credit</th>
                        <th className="p-2 text-right font-medium">Balance</th>
                      </tr>
                    </thead>
                    <tbody>
                      {tb.rows.map((r) => (
                        <tr key={r.code} className="border-b">
                          <td className="p-2 tabular">{r.code}</td>
                          <td className="p-2">{r.name}</td>
                          <td className="p-2 text-right tabular">{r.debit ? fmtMVR(r.debit) : '—'}</td>
                          <td className="p-2 text-right tabular">{r.credit ? fmtMVR(r.credit) : '—'}</td>
                          <td className="p-2 text-right tabular">{fmtMVR(r.balance)}</td>
                        </tr>
                      ))}
                      <tr className="border-b bg-muted/40 font-semibold">
                        <td className="p-2" colSpan={2}>TOTAL</td>
                        <td className="p-2 text-right tabular">{fmtMVR(tb.totalDebit)}</td>
                        <td className="p-2 text-right tabular">{fmtMVR(tb.totalCredit)}</td>
                        <td />
                      </tr>
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </TabsContent>

          <TabsContent value="ledger" className="pt-3 space-y-3">
            <div className="grid gap-2 sm:grid-cols-3">
              <div>
                <p className="mb-1 text-xs font-medium">Account</p>
                <OptionsSelect
                  value={accountId}
                  onChange={setAccountId}
                  options={(ctx?.accounts ?? []).map((a) => ({ value: a.id, label: `${a.code} — ${a.name}` }))}
                  placeholder="Select account"
                />
              </div>
              <div>
                <p className="mb-1 text-xs font-medium">From</p>
                <input className="h-9 w-full rounded-md border bg-transparent px-2 text-sm" type="date" value={glFrom} onChange={(e) => setGlFrom(e.target.value)} />
              </div>
              <div>
                <p className="mb-1 text-xs font-medium">To</p>
                <input className="h-9 w-full rounded-md border bg-transparent px-2 text-sm" type="date" value={glTo} onChange={(e) => setGlTo(e.target.value)} />
              </div>
            </div>
            {!accountId ? (
              <EmptyState title="Select an account" hint="The general ledger shows every posted line with a running balance." />
            ) : !gl ? (
              <InlineSpinner />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b text-left text-muted-foreground">
                      <th className="p-2 font-medium">Date</th>
                      <th className="p-2 font-medium">Entry</th>
                      <th className="p-2 font-medium">Memo</th>
                      <th className="p-2 text-right font-medium">Debit</th>
                      <th className="p-2 text-right font-medium">Credit</th>
                      <th className="p-2 text-right font-medium">Balance</th>
                    </tr>
                  </thead>
                  <tbody>
                    {gl.rows.map((r, i) => (
                      <tr key={i} className="border-b">
                        <td className="p-2 tabular whitespace-nowrap">{r.date.slice(0, 10)}</td>
                        <td className="p-2">{r.ref}</td>
                        <td className="p-2">{r.memo}</td>
                        <td className="p-2 text-right tabular">{r.debit ? fmtMVR(r.debit) : ''}</td>
                        <td className="p-2 text-right tabular">{r.credit ? fmtMVR(r.credit) : ''}</td>
                        <td className="p-2 text-right tabular font-medium">{fmtMVR(r.balance)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="mt-2 text-xs text-muted-foreground">
                  {glFrom ? <>Opening balance: <Money cents={gl.opening} /> · </> : null}
                  Closing balance: <Money cents={gl.closing} />
                </p>
              </div>
            )}
          </TabsContent>
        </Tabs>
      </SectionCard>
    </div>
  );
}
