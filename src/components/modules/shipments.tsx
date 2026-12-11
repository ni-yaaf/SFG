'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { api, useApi } from '@/lib/api-client';
import { EmptyState, FieldLabel, InlineSpinner, DateInput, Money, MoneyInput, SectionCard, StatusBadge } from '@/components/shared';
import { fmtDate } from '@/lib/dates';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { EntryDialog, ShipmentForm } from './daily-entry/entry-forms';
import { fmtMVR } from '@/lib/money';

// SFG — shipments & agent settlements (consignment model).

interface ShipmentRow {
  id: string;
  shipNo: string;
  dispatchDate: string;
  destination: string;
  agentName: string;
  status: string;
  dueDate: string | null;
  expectedCents: number;
  actualCents: number | null;
  commissionBp: number;
  commissionCents: number;
  transportCents: number;
  otherDeductionCents: number;
  netSettlementCents: number;
  receivedCents: number;
  outstandingCents: number;
  costOfFishCents: number;
  lines: { speciesName: string; weightG: number; expectedUnitPriceCents: number; lineExpectedCents: number }[];
  payments: { id: string; date: string; amountCents: number; reference: string }[];
}

export function ShipmentsModule() {
  const { data, loading, refresh } = useApi<{ rows: ShipmentRow[] }>('/api/shipments');
  const [settleFor, setSettleFor] = useState<ShipmentRow | null>(null);
  const [payFor, setPayFor] = useState<ShipmentRow | null>(null);

  // settle form state
  const [sDate, setSDate] = useState(new Date().toISOString().slice(0, 10));
  const [actual, setActual] = useState('');
  const [transport, setTransport] = useState('');
  const [other, setOther] = useState('');
  const [receivedNow, setReceivedNow] = useState('');
  const [reference, setReference] = useState('');
  const [sCur, setSCur] = useState('MVR');
  const [sRate, setSRate] = useState('');
  // payment form state
  const [pDate, setPDate] = useState(new Date().toISOString().slice(0, 10));
  const [pAmount, setPAmount] = useState('');

  const actualC = settleFor ? (Math.round(parseFloat(actual || '0') * 100) || 0) : 0;
  const commission = settleFor ? Math.round((actualC * settleFor.commissionBp) / 10000) : 0;
  const net = actualC - commission - (Math.round(parseFloat(transport || '0') * 100) || 0) - (Math.round(parseFloat(other || '0') * 100) || 0);
  const receivedC = Math.min(Math.round(parseFloat(receivedNow || '0') * 100) || 0, Math.max(net, 0));
  const fmtSettleCur = (cents: number) =>
    sCur === 'USD'
      ? `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
      : fmtMVR(cents);

  return (
    <div className="space-y-4">
      <SectionCard
        title="Shipments & agent settlements"
        description="Dispatch moves stock to Fish with Agents (consignment) — no revenue yet. Settlement recognises Malé sales at actual proceeds and tracks the outstanding balance."
        action={
          <EntryDialog
            trigger={<Button size="sm">New shipment</Button>}
            title="Dispatch a shipment"
            description="Agent, destination, species lines with expected prices, commission %."
          >
            {(close) => <ShipmentForm onDone={() => { close(); void refresh(); }} />}
          </EntryDialog>
        }
      >
        {loading && !data ? (
          <InlineSpinner />
        ) : (data?.rows ?? []).length === 0 ? (
          <EmptyState title="No shipments yet" hint="Dispatch fish to your Malé agent here." />
        ) : (
          <div className="space-y-3">
            {(data?.rows ?? []).map((s) => (
              <div key={s.id} className="rounded-lg border p-3">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold">
                      {s.shipNo} — {s.agentName} <StatusBadge status={s.status} />
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Dispatched {fmtDate(s.dispatchDate)} → {s.destination}
                      {s.dueDate ? ` · due ${fmtDate(s.dueDate)}` : ''}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {s.status === 'DISPATCHED' ? (
                      <Button size="sm" onClick={() => { setSettleFor(s); setActual(''); setTransport(''); setOther(''); setReceivedNow(''); }}>
                        Settle
                      </Button>
                    ) : null}
                    {s.status === 'SETTLED' && s.outstandingCents > 0 ? (
                      <Button size="sm" variant="outline" onClick={() => { setPayFor(s); setPAmount(''); }}>
                        Payment received
                      </Button>
                    ) : null}
                  </div>
                </div>
                <div className="grid gap-x-4 gap-y-1 text-xs sm:grid-cols-2 lg:grid-cols-4">
                  <p className="flex justify-between gap-2"><span className="text-muted-foreground">Lines</span>
                    <span className="tabular">{s.lines.map((l) => `${l.speciesName} ${(l.weightG / 1000).toFixed(0)}kg`).join(', ')}</span>
                  </p>
                  <p className="flex justify-between gap-2"><span className="text-muted-foreground">Expected proceeds</span><Money cents={s.expectedCents} /></p>
                  {s.status === 'SETTLED' ? (
                    <>
                      <p className="flex justify-between gap-2"><span className="text-muted-foreground">Actual proceeds</span><Money cents={s.actualCents ?? 0} /></p>
                      <p className="flex justify-between gap-2"><span className="text-muted-foreground">Commission</span><Money cents={s.commissionCents} /></p>
                      <p className="flex justify-between gap-2"><span className="text-muted-foreground">Transport / other</span><span className="tabular">{fmtMVR(s.transportCents)} / {fmtMVR(s.otherDeductionCents)}</span></p>
                      <p className="flex justify-between gap-2"><span className="text-muted-foreground">Net settlement</span><Money cents={s.netSettlementCents} /></p>
                      <p className="flex justify-between gap-2"><span className="text-muted-foreground">Received</span><Money cents={s.receivedCents} /></p>
                      <p className="flex justify-between gap-2 font-semibold"><span className="text-muted-foreground">Outstanding</span><Money cents={s.outstandingCents} colored /></p>
                    </>
                  ) : (
                    <p className="flex justify-between gap-2"><span className="text-muted-foreground">Consignment cost</span><Money cents={s.costOfFishCents} /></p>
                  )}
                </div>
                {s.payments.length > 0 ? (
                  <p className="mt-2 border-t pt-2 text-[11px] text-muted-foreground">
                    Payments: {s.payments.map((p) => `${fmtDate(p.date)} ${fmtMVR(p.amountCents)}${p.reference ? ` (${p.reference})` : ''}`).join(' · ')}
                  </p>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </SectionCard>

      {/* settle dialog */}
      <Dialog open={!!settleFor} onOpenChange={(o) => !o && setSettleFor(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Settle {settleFor?.shipNo}</DialogTitle>
            <p className="text-xs text-muted-foreground">
              {settleFor?.agentName} sold the fish. Enter the actual proceeds and deductions. Net = actual − commission ({((settleFor?.commissionBp ?? 0) / 100).toFixed(1)}%) − transport − other.
            </p>
          </DialogHeader>
          <div className="rounded-lg border bg-muted/30 p-2 text-[11px] text-muted-foreground">
            Agents often remit in US dollars. Choose USD to enter the proceeds in dollars — they convert to MVR at the latest saved rate (Settings → Exchange rates).
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <div>
              <FieldLabel>Settlement currency</FieldLabel>
              <select className="h-9 w-full rounded-md border bg-transparent px-2 text-sm" value={sCur} onChange={(e) => setSCur(e.target.value)}>
                <option value="MVR">MVR — Rufiyaa</option>
                <option value="USD">USD — US Dollar</option>
              </select>
            </div>
            {sCur === 'USD' ? (
              <div>
                <FieldLabel hint="Leave blank to use the latest saved rate.">Rate (MVR per 1 USD)</FieldLabel>
                <Input value={sRate} onChange={(e) => setSRate(e.target.value)} inputMode="decimal" placeholder="e.g. 15.42" />
              </div>
            ) : <div />}
            <div>
              <FieldLabel>Settlement date</FieldLabel>
              <DateInput value={sDate} onChange={setSDate} />
            </div>
            <div>
              <FieldLabel>Actual selling proceeds {sCur === 'USD' ? '(USD)' : ''}</FieldLabel>
              <MoneyInput value={actual} onChange={setActual} placeholder={fmtMVR(settleFor?.expectedCents ?? 0)} />
            </div>
            <div>
              <FieldLabel>Transport cost deducted {sCur === 'USD' ? '(USD)' : ''}</FieldLabel>
              <MoneyInput value={transport} onChange={setTransport} />
            </div>
            <div>
              <FieldLabel>Other deductions {sCur === 'USD' ? '(USD)' : ''}</FieldLabel>
              <MoneyInput value={other} onChange={setOther} />
            </div>
            <div>
              <FieldLabel hint={`≤ net ${fmtSettleCur(Math.max(net, 0))}`}>Received now {sCur === 'USD' ? '(USD)' : ''}</FieldLabel>
              <MoneyInput value={receivedNow} onChange={setReceivedNow} />
            </div>
            <div>
              <FieldLabel>Reference</FieldLabel>
              <Input value={reference} onChange={(e) => setReference(e.target.value)} />
            </div>
          </div>
          <div className="rounded-lg border bg-muted/40 p-3 text-xs">
            <p className="flex justify-between"><span className="text-muted-foreground">Commission</span><span className="tabular">{fmtSettleCur(commission)}</span></p>
            <p className="flex justify-between"><span className="text-muted-foreground">Net settlement</span><span className="tabular font-medium">{fmtSettleCur(net)}</span></p>
            <p className="flex justify-between"><span className="text-muted-foreground">Received now</span><span className="tabular">{fmtSettleCur(receivedC)}</span></p>
            <p className="flex justify-between font-semibold"><span className="text-muted-foreground">Outstanding (agent AR)</span><span className="tabular">{fmtSettleCur(Math.max(net - receivedC, 0))}</span></p>
            {sCur === 'USD' ? (
              <p className="mt-1 text-[11px] text-muted-foreground">USD figures convert to MVR at the selected/saved exchange rate on posting.</p>
            ) : null}
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setSettleFor(null)}>Cancel</Button>
            <Button
              size="sm"
              onClick={async () => {
                if (!settleFor) return;
                try {
                  await api.post(`/api/shipments/${settleFor.id}`, {
                    action: 'settle',
                    payload: {
                      settlementDate: new Date(sDate),
                      currency: sCur,
                      fxRateBp: sCur === 'USD' && sRate.trim() ? Math.round((parseFloat(sRate) || 0) * 10000) : undefined,
                      actualCents: actualC,
                      transportCents: Math.round(parseFloat(transport || '0') * 100) || 0,
                      otherDeductionCents: Math.round(parseFloat(other || '0') * 100) || 0,
                      receivedNowCents: receivedC,
                      reference,
                    },
                  });
                  toast.success(`${settleFor.shipNo} settled.`);
                  setSettleFor(null);
                  void refresh();
                } catch (e) {
                  toast.error(e instanceof Error ? e.message : 'Settlement failed.');
                }
              }}
            >
              Post settlement
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* payment dialog */}
      <Dialog open={!!payFor} onOpenChange={(o) => !o && setPayFor(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Agent payment — {payFor?.shipNo}</DialogTitle>
            <p className="text-xs text-muted-foreground">
              Outstanding: {fmtMVR(payFor?.outstandingCents ?? 0)}. This reduces the agent’s Accounts Receivable.
            </p>
          </DialogHeader>
          <div className="grid gap-2 sm:grid-cols-2">
            <div>
              <FieldLabel>Date</FieldLabel>
              <DateInput value={pDate} onChange={setPDate} />
            </div>
            <div>
              <FieldLabel>Amount received</FieldLabel>
              <MoneyInput value={pAmount} onChange={setPAmount} placeholder={fmtMVR(payFor?.outstandingCents ?? 0)} />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setPayFor(null)}>Cancel</Button>
            <Button
              size="sm"
              onClick={async () => {
                if (!payFor) return;
                try {
                  await api.post(`/api/shipments/${payFor.id}`, {
                    action: 'payment',
                    payload: {
                      date: new Date(pDate),
                      amountCents: Math.round(parseFloat(pAmount || '0') * 100) || 0,
                      reference: '',
                    },
                  });
                  toast.success('Payment recorded against the settlement.');
                  setPayFor(null);
                  void refresh();
                } catch (e) {
                  toast.error(e instanceof Error ? e.message : 'Payment failed.');
                }
              }}
            >
              Record payment
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
