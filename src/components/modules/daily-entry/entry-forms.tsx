'use client';

import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { api, useApi } from '@/lib/api-client';
import { useAppCtx, bankOptions, divisionOptions, expenseAccounts, incomeAccounts, customerOptions, supplierOptions, speciesOptions, agentOptions } from '@/store/app-ctx';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { centsOf, DateInput, FieldLabel, gramsOf, KgInput, MoneyInput, OptionsSelect } from '@/components/shared';
import { SCOPE_LABELS } from '@/lib/types';
import { fmtMVR } from '@/lib/money';
import { Loader2, Plus, Trash2 } from 'lucide-react';

// SFG — daily entry forms. Every form submits to the posting engine
// (/api/daily-entry), which validates, generates the balanced journal entry
// and updates the ledgers. "Save draft" stores the payload for review;
// nothing is posted until the administrator says so.

export interface EntryFormProps {
  onDone?: () => void;
  compact?: boolean;
}

function useEntrySubmit(type: string) {
  const [busy, setBusy] = useState(false);
  const submit = async (payload: Record<string, unknown>, draft: boolean, onDone?: () => void) => {
    setBusy(true);
    try {
      const res = await api.post<{ ref: string; status: string; description: string }>('/api/daily-entry', {
        type,
        payload,
        mode: draft ? 'draft' : 'post',
      });
      toast.success(draft ? `Draft ${res.ref} saved for review.` : `${res.ref} posted — journal entry created, ledgers updated.`);
      onDone?.();
      return res;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'The entry was rejected.');
      return null;
    } finally {
      setBusy(false);
    }
  };
  return { busy, submit };
}

// ---------- shared building blocks ----------
export function DivisionPicker({ value, onChange, scope, onScope }: { value: string; onChange: (v: string) => void; scope: string; onScope: (s: string) => void }) {
  const ctx = useAppCtx((s) => s.ctx);
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      <div>
        <FieldLabel>Business division</FieldLabel>
        <OptionsSelect value={value} onChange={onChange} options={divisionOptions(ctx)} placeholder="Select division" />
      </div>
      <div>
        <FieldLabel hint="Shared expenses are allocated across divisions by percentage.">Expense scope</FieldLabel>
        <OptionsSelect value={scope} onChange={onScope} options={Object.entries(SCOPE_LABELS).map(([value, label]) => ({ value, label }))} />
      </div>
    </div>
  );
}

export function BankPicker({ value, onChange, label }: { value: string; onChange: (v: string) => void; label?: string }) {
  const ctx = useAppCtx((s) => s.ctx);
  return (
    <div>
      <FieldLabel>{label ?? 'Cash / bank account'}</FieldLabel>
      <OptionsSelect value={value} onChange={onChange} options={bankOptions(ctx)} placeholder="Select account" />
    </div>
  );
}


// ---------- currency (MVR / USD) ----------
export function rateBpOf(rate: string): number | undefined {
  if (!rate.trim()) return undefined;
  const v = parseFloat(rate.replace(',', '.'));
  return isFinite(v) && v > 0 ? Math.round(v * 10000) : undefined;
}

export function CurrencyPicker({ value, onChange, rate, onRate, label }: {
  value: string;
  onChange: (v: string) => void;
  rate: string;
  onRate: (v: string) => void;
  label?: string;
}) {
  const { data } = useApi<{ rates: { id: string; date: string; rateBp: number }[] }>('/api/fx?view=rates');
  const latest = data?.rates?.[0];
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      <div>
        <FieldLabel hint={value === 'USD' ? 'Amounts on this form are entered in USD and converted to MVR (the book currency) at the rate below.' : 'The books are kept in MVR. Choose USD only for dollar deals.'}>
          {label ?? 'Currency'}
        </FieldLabel>
        <OptionsSelect
          value={value}
          onChange={onChange}
          options={[
            { value: 'MVR', label: 'MVR — Rufiyaa' },
            { value: 'USD', label: 'USD — US Dollar' },
          ]}
        />
      </div>
      {value === 'USD' ? (
        <div>
          <FieldLabel hint={latest ? `Latest saved rate ${(latest.rateBp / 10000).toFixed(4)} — leave blank to use it. Manage rates in Settings → Exchange rates.` : 'No rate saved yet — enter one, or add it in Settings → Exchange rates.'}>
            Rate (MVR per 1 USD)
          </FieldLabel>
          <Input value={rate} onChange={(e) => onRate(e.target.value)} placeholder={latest ? (latest.rateBp / 10000).toFixed(4) : 'e.g. 15.42'} inputMode="decimal" />
        </div>
      ) : (
        <div />
      )}
    </div>
  );
}

function Notes({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <div>
      <FieldLabel>Notes</FieldLabel>
      <Textarea rows={2} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder ?? 'Optional notes stored with the entry'} />
    </div>
  );
}

function ReviewRow({ items }: { items: { label: string; value: string }[] }) {
  return (
    <div className="rounded-lg border bg-muted/40 p-3">
      <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Review before posting</p>
      <div className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
        {items.map((i) => (
          <p key={i.label} className="flex justify-between gap-2 text-xs">
            <span className="text-muted-foreground">{i.label}</span>
            <span className="tabular font-medium">{i.value}</span>
          </p>
        ))}
      </div>
      <p className="mt-1.5 text-[10px] text-muted-foreground">
        A balanced journal entry is generated automatically. Drafts post only after your review.
      </p>
    </div>
  );
}

function Actions({ busy, onPost, onDraft, onDone }: { busy: boolean; onPost: () => void; onDraft: () => void; onDone?: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {onDone ? (
        <Button variant="ghost" size="sm" onClick={onDone} disabled={busy}>
          Cancel
        </Button>
      ) : null}
      <Button variant="outline" size="sm" onClick={onDraft} disabled={busy}>
        Save as draft
      </Button>
      <Button size="sm" onClick={onPost} disabled={busy}>
        {busy ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : null} Post now
      </Button>
    </div>
  );
}

const today = () => new Date().toISOString().slice(0, 10);

// ---------- species lines editor ----------
interface LineState {
  speciesId: string;
  weight: string;
  pieces: string;
  price: string;
}
function SpeciesLines({ lines, setLines, priceLabel }: { lines: LineState[]; setLines: (l: LineState[]) => void; priceLabel: string }) {
  const ctx = useAppCtx((s) => s.ctx);
  const species = ctx?.species ?? [];
  return (
    <div className="space-y-2">
      <FieldLabel hint="One line per species — combine weights of the same species.">Fish lines</FieldLabel>
      {lines.map((l, i) => (
        <div key={i} className="grid gap-2 rounded-lg border p-2 sm:grid-cols-[1.4fr_1fr_0.8fr_1.2fr_auto]">
          <OptionsSelect
            value={l.speciesId}
            onChange={(v) => setLines(lines.map((x, j) => (j === i ? { ...x, speciesId: v } : x)))}
            options={species.map((s) => ({ value: s.id, label: s.localName ? `${s.name} (${s.localName})` : s.name }))}
            placeholder="Species"
          />
          <KgInput value={l.weight} onChange={(v) => setLines(lines.map((x, j) => (j === i ? { ...x, weight: v } : x)))} placeholder="kg" />
          <Input
            className="tabular"
            inputMode="numeric"
            placeholder="pcs"
            value={l.pieces}
            onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, pieces: e.target.value } : x)))}
          />
          <MoneyInput value={l.price} onChange={(v) => setLines(lines.map((x, j) => (j === i ? { ...x, price: v } : x)))} placeholder="per kg" />
          <Button variant="ghost" size="icon" className="h-9 w-9" onClick={() => setLines(lines.filter((_, j) => j !== i))} aria-label="Remove line">
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
      ))}
      <p className="text-[10px] text-muted-foreground">Column order: species · weight (kg) · pieces · {priceLabel} per kg.</p>
      <Button variant="outline" size="sm" onClick={() => setLines([...lines, { speciesId: '', weight: '', pieces: '', price: '' }])}>
        <Plus className="mr-1 h-4 w-4" /> Add species
      </Button>
    </div>
  );
}

function buildLinePayload(lines: LineState[], priceKey: string) {
  return lines
    .filter((l) => l.speciesId && gramsOf(l.weight))
    .map((l) => ({
      speciesId: l.speciesId,
      weightG: gramsOf(l.weight)!,
      pieces: l.pieces ? parseInt(l.pieces, 10) || null : null,
      [priceKey]: l.price ? centsOf(l.price) ?? 0 : 0,
    }));
}

// ================= INCOME =================
export function IncomeForm({ onDone }: EntryFormProps) {
  const ctx = useAppCtx((s) => s.ctx);
  const { busy, submit } = useEntrySubmit('INCOME');
  const [date, setDate] = useState(today());
  const [amount, setAmount] = useState('');
  const [accountId, setAccountId] = useState('4100');
  const [bank, setBank] = useState('');
  const [description, setDescription] = useState('');
  const [externalRef, setExternalRef] = useState('');
  const [division, setDivision] = useState('');
  const [scope, setScope] = useState('DIVISION');
  const [cur, setCur] = useState('MVR');
  const [rate, setRate] = useState('');
  const payload = () => ({
    date: new Date(date),
    bankAccountId: bank || undefined,
    amountCents: centsOf(amount) ?? 0,
    incomeAccountId: accountId || undefined,
    currency: cur, fxRateBp: rateBpOf(rate),
    description,
    externalRef: externalRef || null,
    divisionId: scope === 'DIVISION' ? division || null : null,
    divisionScope: scope,
  });
  const valid = !!bank && (centsOf(amount) ?? 0) > 0;
  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <FieldLabel>Date</FieldLabel>
          <DateInput value={date} onChange={setDate} />
        </div>
        <BankPicker value={bank} onChange={setBank} label="Received into" />
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <FieldLabel>Amount</FieldLabel>
          <MoneyInput value={amount} onChange={setAmount} />
        </div>
        <div>
          <FieldLabel>Income category</FieldLabel>
          <OptionsSelect value={accountId} onChange={setAccountId} options={incomeAccounts(ctx)} />
        </div>
      </div>
      <DivisionPicker value={division} onChange={setDivision} scope={scope} onScope={setScope} />
      <div>
        <FieldLabel>Description</FieldLabel>
        <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. Ice sold to Holhudhoo" />
      </div>
      <div>
        <FieldLabel hint="Your own reference number, if any.">Reference</FieldLabel>
        <Input value={externalRef} onChange={(e) => setExternalRef(e.target.value)} />
      </div>
      <CurrencyPicker value={cur} onChange={setCur} rate={rate} onRate={setRate} />
      <ReviewRow
        items={[
          { label: 'Debit', value: `${fmtMVR(centsOf(amount) ?? 0)} → selected cash/bank account` },
          { label: 'Credit', value: `${fmtMVR(centsOf(amount) ?? 0)} → selected income account` },
        ]}
      />
      <Actions busy={busy} onDone={onDone} onDraft={() => valid && submit(payload(), true, onDone)} onPost={() => valid && submit(payload(), false, onDone)} />
      {!valid ? <p className="text-right text-[11px] text-muted-foreground">Amount and receiving account are required.</p> : null}
    </div>
  );
}

// ================= EXPENSE =================
export function ExpenseForm({ onDone }: EntryFormProps) {
  const ctx = useAppCtx((s) => s.ctx);
  const { busy, submit } = useEntrySubmit('EXPENSE');
  const [date, setDate] = useState(today());
  const [amount, setAmount] = useState('');
  const [paidNow, setPaidNow] = useState('');
  const [accountId, setAccountId] = useState('5000');
  const [bank, setBank] = useState('');
  const [supplier, setSupplier] = useState('');
  const [description, setDescription] = useState('');
  const [externalRef, setExternalRef] = useState('');
  const [division, setDivision] = useState('');
  const [scope, setScope] = useState('DIVISION');
  const [tab, setTab] = useState('cash');
  const total = centsOf(amount) ?? 0;
  const paid = tab === 'credit' ? 0 : Math.min(centsOf(paidNow) ?? total, total);
  const credit = total - paid;
  const [cur, setCur] = useState('MVR');
  const [rate, setRate] = useState('');
  const payload = () => ({
    date: new Date(date),
    amountCents: total,
    expenseAccountId: accountId,
    currency: cur, fxRateBp: rateBpOf(rate),
    bankAccountId: tab === 'cash' ? bank || undefined : null,
    supplierId: tab === 'credit' || credit > 0 ? supplier || undefined : undefined,
    paidNowCents: tab === 'cash' ? paid : 0,
    description,
    externalRef: externalRef || null,
    divisionId: scope === 'DIVISION' ? division || null : null,
    divisionScope: scope,
  });
  const valid = total > 0 && (tab === 'cash' ? !!bank : !!supplier);
  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <FieldLabel>Date</FieldLabel>
          <DateInput value={date} onChange={setDate} />
        </div>
        <div>
          <FieldLabel>Expense category</FieldLabel>
          <OptionsSelect value={accountId} onChange={setAccountId} options={expenseAccounts(ctx)} />
        </div>
      </div>
      <div>
        <FieldLabel>Total amount</FieldLabel>
        <MoneyInput value={amount} onChange={setAmount} />
      </div>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="w-full">
          <TabsTrigger value="cash" className="flex-1">Paid now</TabsTrigger>
          <TabsTrigger value="credit" className="flex-1">On credit</TabsTrigger>
        </TabsList>
        <TabsContent value="cash" className="space-y-3 pt-2">
          <div className="grid gap-2 sm:grid-cols-2">
            <BankPicker value={bank} onChange={setBank} label="Paid from" />
            <div>
              <FieldLabel hint="Leave blank to pay the full amount now.">Paid now (part-payment)</FieldLabel>
              <MoneyInput value={paidNow} onChange={setPaidNow} placeholder={fmtMVR(total)} />
            </div>
          </div>
          {credit > 0 ? (
            <div>
              <FieldLabel hint={`The outstanding ${fmtMVR(credit)} is recorded in Accounts Payable.`}>Supplier for the balance</FieldLabel>
              <OptionsSelect value={supplier} onChange={setSupplier} options={supplierOptions(ctx)} />
            </div>
          ) : null}
        </TabsContent>
        <TabsContent value="credit" className="pt-2">
          <FieldLabel hint="The full amount is recorded as owed to the supplier.">Supplier</FieldLabel>
          <OptionsSelect value={supplier} onChange={setSupplier} options={supplierOptions(ctx)} />
        </TabsContent>
      </Tabs>
      <DivisionPicker value={division} onChange={setDivision} scope={scope} onScope={setScope} />
      <div>
        <FieldLabel>Description</FieldLabel>
        <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. Fuel for dhoni — 2 drums" />
      </div>
      <div>
        <FieldLabel hint="Receipt/invoice number from the supplier.">Reference</FieldLabel>
        <Input value={externalRef} onChange={(e) => setExternalRef(e.target.value)} />
      </div>
      <CurrencyPicker value={cur} onChange={setCur} rate={rate} onRate={setRate} />
      <ReviewRow
        items={[
          { label: 'Debit', value: `${fmtMVR(total)} → ${ctx?.accounts.find((a) => a.code === accountId)?.name ?? 'expense'}` },
          {
            label: 'Credit',
            value: tab === 'credit' ? `${fmtMVR(total)} → Accounts Payable (owed)` : paid < total ? `${fmtMVR(paid)} cash + ${fmtMVR(credit)} AP` : `${fmtMVR(total)} → selected account`,
          },
        ]}
      />
      <Actions busy={busy} onDone={onDone} onDraft={() => valid && submit(payload(), true, onDone)} onPost={() => valid && submit(payload(), false, onDone)} />
      {!valid ? <p className="text-right text-[11px] text-muted-foreground">Amount and paying account (or supplier) are required.</p> : null}
    </div>
  );
}

// ================= FISH SALE =================
export function FishSaleForm({ onDone }: EntryFormProps) {
  const ctx = useAppCtx((s) => s.ctx);
  const { busy, submit } = useEntrySubmit('FISH_SALE');
  const { data: tripsData } = useApi<{ rows: { id: string; tripNo: string; vessel: string }[] }>('/api/fishery');
  const [date, setDate] = useState(today());
  const [customerId, setCustomerId] = useState('');
  const [channel, setChannel] = useState('LOCAL');
  const [lines, setLines] = useState<LineState[]>([{ speciesId: '', weight: '', pieces: '', price: '' }]);
  const [received, setReceived] = useState('');
  const [bank, setBank] = useState('');
  const [discount, setDiscount] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [tripId, setTripId] = useState('');
  const [invoice, setInvoice] = useState(true);
  const [notes, setNotes] = useState('');
  const [division, setDivision] = useState('');
  const [scope, setScope] = useState('DIVISION');
  const subtotal = useMemo(() => lines.reduce((s, l) => s + ((gramsOf(l.weight) ?? 0) * (centsOf(l.price) ?? 0)) / 1000, 0), [lines]);
  const totalCents = Math.round(subtotal);
  const discountCents = Math.min(centsOf(discount) ?? 0, totalCents);
  const total = totalCents - discountCents;
  const receivedCents = Math.min(centsOf(received) ?? 0, total);
  const onCredit = total - receivedCents;
  const [cur, setCur] = useState('MVR');
  const [rate, setRate] = useState('');
  const payload = () => ({
    date: new Date(date),
    customerId,
    channel,
    tripId: tripId || null,
    currency: cur, fxRateBp: rateBpOf(rate),
    dueDate: dueDate ? new Date(dueDate) : null,
    discountCents,
    lines: buildLinePayload(lines, 'unitPriceCents'),
    receivedCents,
    bankAccountId: receivedCents > 0 ? bank || undefined : null,
    notes,
    divisionId: scope === 'DIVISION' ? division || null : null,
    divisionScope: scope,
    createInvoice: invoice,
  });
  const valid = !!customerId && buildLinePayload(lines, 'unitPriceCents').length > 0 && total > 0 && (receivedCents === 0 || !!bank);
  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <FieldLabel>Date</FieldLabel>
          <DateInput value={date} onChange={setDate} />
        </div>
        <div>
          <FieldLabel>Customer</FieldLabel>
          <OptionsSelect
            value={customerId}
            onChange={setCustomerId}
            options={customerOptions(ctx).filter((o) => !o.label.includes('(agent)'))}
            placeholder="Select customer"
          />
        </div>
      </div>
      <div className="grid gap-2 sm:grid-cols-3">
        <div>
          <FieldLabel>Channel</FieldLabel>
          <OptionsSelect value={channel} onChange={setChannel} options={[{ value: 'LOCAL', label: 'Local — Velidhoo' }, { value: 'WHOLESALE', label: 'Wholesale' }]} />
        </div>
        <div>
          <FieldLabel>Received now</FieldLabel>
          <MoneyInput value={received} onChange={setReceived} placeholder={fmtMVR(total)} />
        </div>
        <BankPicker value={bank} onChange={setBank} label="Received into" />
      </div>
      <SpeciesLines lines={lines} setLines={setLines} priceLabel={cur === 'USD' ? `USD selling price` : 'MVR selling price'} />
      <div className="grid gap-2 sm:grid-cols-3">
        <div>
          <FieldLabel>Discount</FieldLabel>
          <MoneyInput value={discount} onChange={setDiscount} />
        </div>
        <div>
          <FieldLabel hint="When the credit part is due.">Payment due date</FieldLabel>
          <DateInput value={dueDate} onChange={setDueDate} />
        </div>
        <div>
          <FieldLabel hint="Optional — links revenue to a trip for per-trip profit.">From fishing trip</FieldLabel>
          <OptionsSelect
            value={tripId}
            onChange={setTripId}
            options={(tripsData?.rows ?? []).slice(0, 30).map((t) => ({ value: t.id, label: `${t.tripNo} — ${t.vessel}` }))}
            placeholder="— none —"
          />
        </div>
      </div>
      <DivisionPicker value={division} onChange={setDivision} scope={scope} onScope={setScope} />
      <label className="flex items-center gap-2 text-xs">
        <input type="checkbox" checked={invoice} onChange={(e) => setInvoice(e.target.checked)} className="h-4 w-4 accent-[color:var(--gold)]" />
        Generate an invoice for this sale
      </label>
      <Notes value={notes} onChange={setNotes} />
      <CurrencyPicker value={cur} onChange={setCur} rate={rate} onRate={setRate} />
      <ReviewRow
        items={[
          { label: 'Sale total (after discount)', value: fmtMVR(total) },
          { label: 'Received now', value: fmtMVR(receivedCents) },
          { label: 'On credit (Accounts Receivable)', value: fmtMVR(onCredit) },
          { label: 'Inventory + COGS', value: 'Stock consumed at weighted-average cost automatically' },
        ]}
      />
      <Actions busy={busy} onDone={onDone} onDraft={() => valid && submit(payload(), true, onDone)} onPost={() => valid && submit(payload(), false, onDone)} />
      {!valid ? <p className="text-right text-[11px] text-muted-foreground">Customer, at least one fish line and a valid amount are required.</p> : null}
    </div>
  );
}

// ================= FISH PURCHASE =================
export function PurchaseForm({ onDone }: EntryFormProps) {
  const ctx = useAppCtx((s) => s.ctx);
  const { busy, submit } = useEntrySubmit('FISH_PURCHASE');
  const [date, setDate] = useState(today());
  const [supplierId, setSupplierId] = useState('');
  const [lines, setLines] = useState<LineState[]>([{ speciesId: '', weight: '', pieces: '', price: '' }]);
  const [paidNow, setPaidNow] = useState('');
  const [bank, setBank] = useState('');
  const [notes, setNotes] = useState('');
  const [externalRef, setExternalRef] = useState('');
  const [division, setDivision] = useState('');
  const [scope, setScope] = useState('DIVISION');
  const total = Math.round(lines.reduce((s, l) => s + ((gramsOf(l.weight) ?? 0) * (centsOf(l.price) ?? 0)) / 1000, 0));
  const paid = Math.min(centsOf(paidNow) ?? total, total);
  const credit = total - paid;
  const [cur, setCur] = useState('MVR');
  const [rate, setRate] = useState('');
  const payload = () => ({
    date: new Date(date),
    supplierId,
    lines: buildLinePayload(lines, 'unitCostCents'),
    currency: cur, fxRateBp: rateBpOf(rate),
    paidNowCents: paid,
    bankAccountId: paid > 0 ? bank || undefined : null,
    notes,
    externalRef: externalRef || null,
    divisionId: scope === 'DIVISION' ? division || null : null,
    divisionScope: scope,
  });
  const valid = !!supplierId && buildLinePayload(lines, 'unitCostCents').length > 0 && total > 0 && (paid === 0 || !!bank);
  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <FieldLabel>Date</FieldLabel>
          <DateInput value={date} onChange={setDate} />
        </div>
        <div>
          <FieldLabel>Supplier</FieldLabel>
          <OptionsSelect value={supplierId} onChange={setSupplierId} options={supplierOptions(ctx)} placeholder="Select supplier" />
        </div>
      </div>
      <SpeciesLines lines={lines} setLines={setLines} priceLabel={cur === 'USD' ? `USD cost` : 'MVR cost'} />
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <FieldLabel hint="Leave blank to pay everything now.">Paid now</FieldLabel>
          <MoneyInput value={paidNow} onChange={setPaidNow} placeholder={fmtMVR(total)} />
        </div>
        <BankPicker value={bank} onChange={setBank} label="Paid from" />
      </div>
      <DivisionPicker value={division} onChange={setDivision} scope={scope} onScope={setScope} />
      <Notes value={notes} onChange={setNotes} placeholder="e.g. Bigeye scad from Malé market" />
      <div>
        <FieldLabel hint="Supplier invoice / receipt number.">Reference</FieldLabel>
        <Input value={externalRef} onChange={(e) => setExternalRef(e.target.value)} />
      </div>
      <CurrencyPicker value={cur} onChange={setCur} rate={rate} onRate={setRate} />
      <ReviewRow
        items={[
          { label: 'Purchase total', value: fmtMVR(total) },
          { label: 'Paid now', value: fmtMVR(paid) },
          { label: 'On credit (Accounts Payable)', value: fmtMVR(credit) },
          { label: 'Inventory', value: 'Stock enters at purchase cost (weighted average updated)' },
        ]}
      />
      <Actions busy={busy} onDone={onDone} onDraft={() => valid && submit(payload(), true, onDone)} onPost={() => valid && submit(payload(), false, onDone)} />
      {!valid ? <p className="text-right text-[11px] text-muted-foreground">Supplier and at least one fish line are required.</p> : null}
    </div>
  );
}

// ================= FISHING TRIP =================
export function TripForm({ onDone }: EntryFormProps) {
  const ctx = useAppCtx((s) => s.ctx);
  const { busy, submit } = useEntrySubmit('FISHING_TRIP');
  const [startDate, setStartDate] = useState(today());
  const [endDate, setEndDate] = useState('');
  const [vessel, setVessel] = useState('');
  const [crew, setCrew] = useState('');
  const [fuel, setFuel] = useState('');
  const [other, setOther] = useState('');
  const [paidNow, setPaidNow] = useState('');
  const [bank, setBank] = useState('');
  const [supplier, setSupplier] = useState('');
  const [catches, setCatches] = useState<LineState[]>([{ speciesId: '', weight: '', pieces: '', price: '' }]);
  const [notes, setNotes] = useState('');
  const [division, setDivision] = useState('');
  const [scope, setScope] = useState('DIVISION');
  const fuelC = centsOf(fuel) ?? 0;
  const otherC = centsOf(other) ?? 0;
  const total = fuelC + otherC;
  const totalWeight = catches.reduce((s, c) => s + (gramsOf(c.weight) ?? 0), 0);
  const paid = Math.min(centsOf(paidNow) ?? total, total);
  const credit = total - paid;
  const costPerKg = totalWeight > 0 ? Math.round(total / (totalWeight / 1000)) : 0;
  const payload = () => ({
    startDate: new Date(startDate),
    endDate: endDate ? new Date(endDate) : null,
    vessel: vessel.trim(),
    crew,
    fuelCents: fuelC,
    otherCents: otherC,
    paidNowCents: paid,
    bankAccountId: paid > 0 ? bank || undefined : null,
    supplierId: credit > 0 ? supplier || undefined : undefined,
    catches: catches
      .filter((c) => c.speciesId && gramsOf(c.weight))
      .map((c) => ({ speciesId: c.speciesId, weightG: gramsOf(c.weight)!, pieces: c.pieces ? parseInt(c.pieces, 10) || null : null })),
    notes,
    divisionId: scope === 'DIVISION' ? division || null : null,
    divisionScope: scope,
  });
  const valid = vessel.trim().length > 0 && total > 0 && (paid === 0 || !!bank) && (credit === 0 || !!supplier);
  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-3">
        <div>
          <FieldLabel>Start date</FieldLabel>
          <DateInput value={startDate} onChange={setStartDate} />
        </div>
        <div>
          <FieldLabel hint="For duration stats.">End date</FieldLabel>
          <DateInput value={endDate} onChange={setEndDate} />
        </div>
        <div>
          <FieldLabel>Vessel</FieldLabel>
          <Input value={vessel} onChange={(e) => setVessel(e.target.value)} placeholder="e.g. Fathuhullah" />
        </div>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <FieldLabel>Fuel cost</FieldLabel>
          <MoneyInput value={fuel} onChange={setFuel} />
        </div>
        <div>
          <FieldLabel hint="Ice, bait, supplies — anything beside fuel.">Other costs</FieldLabel>
          <MoneyInput value={other} onChange={setOther} />
        </div>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <FieldLabel hint="Leave blank to pay all costs now.">Paid now</FieldLabel>
          <MoneyInput value={paidNow} onChange={setPaidNow} placeholder={fmtMVR(total)} />
        </div>
        <BankPicker value={bank} onChange={setBank} label="Paid from" />
      </div>
      {credit > 0 ? (
        <div>
          <FieldLabel hint={`The unpaid ${fmtMVR(credit)} is owed to the supplier.`}>Supplier for the balance</FieldLabel>
          <OptionsSelect value={supplier} onChange={setSupplier} options={supplierOptions(ctx)} />
        </div>
      ) : null}
      <div className="space-y-2">
        <FieldLabel hint="Internally caught fish — enters inventory at trip cost, allocated by weight share.">Catch (per species)</FieldLabel>
        {catches.map((c, i) => (
          <div key={i} className="grid gap-2 rounded-lg border p-2 sm:grid-cols-[1.6fr_1fr_0.8fr_auto]">
            <OptionsSelect
              value={c.speciesId}
              onChange={(v) => setCatches(catches.map((x, j) => (j === i ? { ...x, speciesId: v } : x)))}
              options={speciesOptions(ctx)}
              placeholder="Species"
            />
            <KgInput value={c.weight} onChange={(v) => setCatches(catches.map((x, j) => (j === i ? { ...x, weight: v } : x)))} placeholder="kg" />
            <Input
              className="tabular"
              inputMode="numeric"
              placeholder="pcs"
              value={c.pieces}
              onChange={(e) => setCatches(catches.map((x, j) => (j === i ? { ...x, pieces: e.target.value } : x)))}
            />
            <Button variant="ghost" size="icon" className="h-9 w-9" onClick={() => setCatches(catches.filter((_, j) => j !== i))} aria-label="Remove">
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
        ))}
        <Button variant="outline" size="sm" onClick={() => setCatches([...catches, { speciesId: '', weight: '', pieces: '', price: '' }])}>
          <Plus className="mr-1 h-4 w-4" /> Add species
        </Button>
      </div>
      <div>
        <FieldLabel>Crew</FieldLabel>
        <Input value={crew} onChange={(e) => setCrew(e.target.value)} placeholder="e.g. 4 crew" />
      </div>
      <DivisionPicker value={division} onChange={setDivision} scope={scope} onScope={setScope} />
      <Notes value={notes} onChange={setNotes} placeholder="Weather, location, notes" />
      <ReviewRow
        items={[
          { label: 'Trip cost', value: fmtMVR(total) },
          { label: 'Total catch', value: `${(totalWeight / 1000).toFixed(1)} kg` },
          { label: 'Cost per kg', value: totalWeight ? fmtMVR(costPerKg) : '— (no catch: costs expensed)' },
          { label: 'Paid / credit', value: `${fmtMVR(paid)} / ${fmtMVR(credit)}` },
        ]}
      />
      <Actions busy={busy} onDone={onDone} onDraft={() => valid && submit(payload(), true, onDone)} onPost={() => valid && submit(payload(), false, onDone)} />
      {!valid ? <p className="text-right text-[11px] text-muted-foreground">Vessel, costs and payment details are required.</p> : null}
    </div>
  );
}

// ================= SHIPMENT DISPATCH =================
export function ShipmentForm({ onDone }: EntryFormProps) {
  const ctx = useAppCtx((s) => s.ctx);
  const { busy, submit } = useEntrySubmit('SHIPMENT');
  const [dispatchDate, setDispatchDate] = useState(today());
  const [agentId, setAgentId] = useState('');
  const [destination, setDestination] = useState('Malé');
  const [dueDate, setDueDate] = useState('');
  const [commission, setCommission] = useState('8');
  const [lines, setLines] = useState<LineState[]>([{ speciesId: '', weight: '', pieces: '', price: '' }]);
  const [notes, setNotes] = useState('');
  const [division, setDivision] = useState('');
  const [scope, setScope] = useState('DIVISION');
  const expected = Math.round(lines.reduce((s, l) => s + ((gramsOf(l.weight) ?? 0) * (centsOf(l.price) ?? 0)) / 1000, 0));
  const payload = () => ({
    dispatchDate: new Date(dispatchDate),
    destination,
    agentId,
    dueDate: dueDate ? new Date(dueDate) : null,
    commissionBp: Math.round((parseFloat(commission) || 0) * 100),
    lines: buildLinePayload(lines, 'expectedUnitPriceCents'),
    notes,
    divisionId: scope === 'DIVISION' ? division || null : null,
    divisionScope: scope,
  });
  const valid = !!agentId && buildLinePayload(lines, 'expectedUnitPriceCents').length > 0;
  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <FieldLabel>Dispatch date</FieldLabel>
          <DateInput value={dispatchDate} onChange={setDispatchDate} />
        </div>
        <div>
          <FieldLabel>Agent (Malé)</FieldLabel>
          <OptionsSelect value={agentId} onChange={setAgentId} options={agentOptions(ctx)} placeholder="Select agent" />
        </div>
      </div>
      <div className="grid gap-2 sm:grid-cols-3">
        <div>
          <FieldLabel>Destination</FieldLabel>
          <Input value={destination} onChange={(e) => setDestination(e.target.value)} />
        </div>
        <div>
          <FieldLabel hint="When the settlement is due.">Settlement due</FieldLabel>
          <DateInput value={dueDate} onChange={setDueDate} />
        </div>
        <div>
          <FieldLabel hint="Deducted from proceeds at settlement.">Agent commission %</FieldLabel>
          <Input className="tabular" inputMode="decimal" value={commission} onChange={(e) => setCommission(e.target.value)} />
        </div>
      </div>
      <SpeciesLines lines={lines} setLines={setLines} priceLabel="expected price" />
      <DivisionPicker value={division} onChange={setDivision} scope={scope} onScope={setScope} />
      <Notes value={notes} onChange={setNotes} placeholder="Speedboat, carrier, etc." />
      <ReviewRow
        items={[
          { label: 'Expected proceeds', value: fmtMVR(expected) },
          { label: 'Accounting at dispatch', value: 'Stock → Fish with Agents (consignment). No revenue yet.' },
          { label: 'Revenue', value: 'Recognised at settlement (actual proceeds)' },
        ]}
      />
      <Actions busy={busy} onDone={onDone} onDraft={() => valid && submit(payload(), true, onDone)} onPost={() => valid && submit(payload(), false, onDone)} />
      {!valid ? <p className="text-right text-[11px] text-muted-foreground">An agent and at least one fish line are required.</p> : null}
    </div>
  );
}

// ================= CUSTOMER PAYMENT =================
export function CustomerPaymentForm({ onDone, fixedCustomer }: EntryFormProps & { fixedCustomer?: string }) {
  const ctx = useAppCtx((s) => s.ctx);
  const { busy, submit } = useEntrySubmit('CUSTOMER_PAYMENT');
  const [date, setDate] = useState(today());
  const [customerId, setCustomerId] = useState(fixedCustomer ?? '');
  const [amount, setAmount] = useState('');
  const [bank, setBank] = useState('');
  const [reference, setReference] = useState('');
  const [cur, setCur] = useState('MVR');
  const [rate, setRate] = useState('');
  const payload = () => ({ date: new Date(date), customerId, amountCents: centsOf(amount) ?? 0, bankAccountId: bank, reference, currency: cur, fxRateBp: rateBpOf(rate) });
  const valid = !!customerId && (centsOf(amount) ?? 0) > 0 && !!bank;
  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <FieldLabel>Date</FieldLabel>
          <DateInput value={date} onChange={setDate} />
        </div>
        <div>
          <FieldLabel>Customer</FieldLabel>
          <OptionsSelect
            value={customerId}
            onChange={setCustomerId}
            options={customerOptions(ctx).filter((o) => !o.label.includes('(agent)'))}
            placeholder="Select customer"
          />
        </div>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <FieldLabel>Amount received</FieldLabel>
          <MoneyInput value={amount} onChange={setAmount} />
        </div>
        <BankPicker value={bank} onChange={setBank} label="Received into" />
      </div>
      <div>
        <FieldLabel>Reference</FieldLabel>
        <Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="e.g. bank transfer slip no." />
      </div>
      <CurrencyPicker value={cur} onChange={setCur} rate={rate} onRate={setRate} />
      <ReviewRow
        items={[
          { label: 'Debit', value: `${fmtMVR(centsOf(amount) ?? 0)} → selected account` },
          { label: 'Credit', value: `${fmtMVR(centsOf(amount) ?? 0)} → Accounts Receivable (allocated FIFO to open sales)` },
        ]}
      />
      <Actions busy={busy} onDone={onDone} onDraft={() => valid && submit(payload(), true, onDone)} onPost={() => valid && submit(payload(), false, onDone)} />
      {!valid ? <p className="text-right text-[11px] text-muted-foreground">Customer, amount and account are required.</p> : null}
    </div>
  );
}

// ================= SUPPLIER PAYMENT =================
export function SupplierPaymentForm({ onDone, fixedSupplier }: EntryFormProps & { fixedSupplier?: string }) {
  const ctx = useAppCtx((s) => s.ctx);
  const { busy, submit } = useEntrySubmit('SUPPLIER_PAYMENT');
  const [date, setDate] = useState(today());
  const [supplierId, setSupplierId] = useState(fixedSupplier ?? '');
  const [amount, setAmount] = useState('');
  const [bank, setBank] = useState('');
  const [reference, setReference] = useState('');
  const [cur, setCur] = useState('MVR');
  const [rate, setRate] = useState('');
  const payload = () => ({ date: new Date(date), supplierId, amountCents: centsOf(amount) ?? 0, bankAccountId: bank, reference, currency: cur, fxRateBp: rateBpOf(rate) });
  const valid = !!supplierId && (centsOf(amount) ?? 0) > 0 && !!bank;
  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <FieldLabel>Date</FieldLabel>
          <DateInput value={date} onChange={setDate} />
        </div>
        <div>
          <FieldLabel>Supplier</FieldLabel>
          <OptionsSelect value={supplierId} onChange={setSupplierId} options={supplierOptions(ctx)} placeholder="Select supplier" />
        </div>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <FieldLabel>Amount paid</FieldLabel>
          <MoneyInput value={amount} onChange={setAmount} />
        </div>
        <BankPicker value={bank} onChange={setBank} label="Paid from" />
      </div>
      <div>
        <FieldLabel>Reference</FieldLabel>
        <Input value={reference} onChange={(e) => setReference(e.target.value)} />
      </div>
      <CurrencyPicker value={cur} onChange={setCur} rate={rate} onRate={setRate} />
      <ReviewRow
        items={[
          { label: 'Debit', value: `${fmtMVR(centsOf(amount) ?? 0)} → Accounts Payable (allocated FIFO to open invoices)` },
          { label: 'Credit', value: `${fmtMVR(centsOf(amount) ?? 0)} → selected account` },
        ]}
      />
      <Actions busy={busy} onDone={onDone} onDraft={() => valid && submit(payload(), true, onDone)} onPost={() => valid && submit(payload(), false, onDone)} />
      {!valid ? <p className="text-right text-[11px] text-muted-foreground">Supplier, amount and account are required.</p> : null}
    </div>
  );
}

// ================= LOANS =================
export function LoanReceivedForm({ onDone }: EntryFormProps) {
  const { busy, submit } = useEntrySubmit('LOAN_RECEIVED');
  const [date, setDate] = useState(today());
  const [counterparty, setCounterparty] = useState('');
  const [principal, setPrincipal] = useState('');
  const [interest, setInterest] = useState('');
  const [term, setTerm] = useState('12');
  const [every, setEvery] = useState('1');
  const [shortTerm, setShortTerm] = useState(true);
  const [bank, setBank] = useState('');
  const [notes, setNotes] = useState('');
  const [cur, setCur] = useState('MVR');
  const [rate, setRate] = useState('');
  const payload = () => ({
    date: new Date(date),
    startDate: new Date(date),
    counterparty: counterparty.trim(),
    principalCents: centsOf(principal) ?? 0,
    currency: cur, fxRateBp: rateBpOf(rate),
    interestBp: Math.round((parseFloat(interest) || 0) * 100),
    termMonths: parseInt(term, 10) || 0,
    installmentEvery: parseInt(every, 10) || 1,
    shortTerm,
    bankAccountId: bank,
    notes,
  });
  const p = centsOf(principal) ?? 0;
  const monthlyInterest = Math.round((p * (parseFloat(interest) || 0)) / 100 / 12);
  const valid = counterparty.trim().length > 0 && p > 0 && !!bank;
  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <FieldLabel>Date received</FieldLabel>
          <DateInput value={date} onChange={setDate} />
        </div>
        <div>
          <FieldLabel>Lender</FieldLabel>
          <Input value={counterparty} onChange={(e) => setCounterparty(e.target.value)} placeholder="e.g. N. Manik / BML" />
        </div>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <FieldLabel>Principal</FieldLabel>
          <MoneyInput value={principal} onChange={setPrincipal} />
        </div>
        <BankPicker value={bank} onChange={setBank} label="Deposited into" />
      </div>
      <div className="grid gap-2 sm:grid-cols-4">
        <div>
          <FieldLabel>Interest % / year</FieldLabel>
          <Input className="tabular" inputMode="decimal" value={interest} onChange={(e) => setInterest(e.target.value)} placeholder="0 = interest-free" />
        </div>
        <div>
          <FieldLabel>Term (months)</FieldLabel>
          <Input className="tabular" inputMode="numeric" value={term} onChange={(e) => setTerm(e.target.value)} placeholder="0 = on demand" />
        </div>
        <div>
          <FieldLabel>Installment every</FieldLabel>
          <Input className="tabular" inputMode="numeric" value={every} onChange={(e) => setEvery(e.target.value)} />
        </div>
        <div>
          <FieldLabel>Classification</FieldLabel>
          <select className="h-9 w-full rounded-md border bg-transparent px-2 text-sm" value={shortTerm ? 'ST' : 'LT'} onChange={(e) => setShortTerm(e.target.value === 'ST')}>
            <option value="ST">Short-term (2100)</option>
            <option value="LT">Long-term (2110)</option>
          </select>
        </div>
      </div>
      <Notes value={notes} onChange={setNotes} placeholder="Purpose, agreement details" />
      <CurrencyPicker value={cur} onChange={setCur} rate={rate} onRate={setRate} />
      <ReviewRow
        items={[
          { label: 'Debit', value: `${fmtMVR(p)} → bank account` },
          { label: 'Credit', value: `${fmtMVR(p)} → ${shortTerm ? 'Short-term' : 'Long-term'} loans` },
          { label: 'Schedule', value: parseInt(term, 10) > 0 ? `${term} months, interest ≈ ${fmtMVR(monthlyInterest)}/month (flat)` : 'On demand — no schedule' },
        ]}
      />
      <Actions busy={busy} onDone={onDone} onDraft={() => valid && submit(payload(), true, onDone)} onPost={() => valid && submit(payload(), false, onDone)} />
      {!valid ? <p className="text-right text-[11px] text-muted-foreground">Lender, principal and receiving account are required.</p> : null}
    </div>
  );
}

export function LoanIssuedForm({ onDone }: EntryFormProps) {
  const ctx = useAppCtx((s) => s.ctx);
  const { busy, submit } = useEntrySubmit('LOAN_ISSUED');
  const [date, setDate] = useState(today());
  const [counterparty, setCounterparty] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [principal, setPrincipal] = useState('');
  const [interest, setInterest] = useState('');
  const [term, setTerm] = useState('6');
  const [bank, setBank] = useState('');
  const [notes, setNotes] = useState('');
  const [cur, setCur] = useState('MVR');
  const [rate, setRate] = useState('');
  const payload = () => ({
    date: new Date(date),
    startDate: new Date(date),
    counterparty: counterparty.trim(),
    customerId: customerId || null,
    principalCents: centsOf(principal) ?? 0,
    currency: cur, fxRateBp: rateBpOf(rate),
    interestBp: Math.round((parseFloat(interest) || 0) * 100),
    termMonths: parseInt(term, 10) || 0,
    installmentEvery: 1,
    bankAccountId: bank,
    notes,
  });
  const p = centsOf(principal) ?? 0;
  const valid = counterparty.trim().length > 0 && p > 0 && !!bank;
  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <FieldLabel>Date issued</FieldLabel>
          <DateInput value={date} onChange={setDate} />
        </div>
        <div>
          <FieldLabel>Borrower</FieldLabel>
          <Input value={counterparty} onChange={(e) => setCounterparty(e.target.value)} placeholder="e.g. Ali Rasheed" />
        </div>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <FieldLabel>Principal</FieldLabel>
          <MoneyInput value={principal} onChange={setPrincipal} />
        </div>
        <BankPicker value={bank} onChange={setBank} label="Paid from" />
      </div>
      <div className="grid gap-2 sm:grid-cols-3">
        <div>
          <FieldLabel>Interest % / year</FieldLabel>
          <Input className="tabular" inputMode="decimal" value={interest} onChange={(e) => setInterest(e.target.value)} placeholder="0 = interest-free" />
        </div>
        <div>
          <FieldLabel>Term (months)</FieldLabel>
          <Input className="tabular" inputMode="numeric" value={term} onChange={(e) => setTerm(e.target.value)} />
        </div>
        <div>
          <FieldLabel hint="Optional link.">Customer record</FieldLabel>
          <OptionsSelect value={customerId} onChange={setCustomerId} options={customerOptions(ctx)} placeholder="— none —" />
        </div>
      </div>
      <Notes value={notes} onChange={setNotes} placeholder="Agreement details" />
      <CurrencyPicker value={cur} onChange={setCur} rate={rate} onRate={setRate} />
      <ReviewRow
        items={[
          { label: 'Debit', value: `${fmtMVR(p)} → Loans Receivable (1260)` },
          { label: 'Credit', value: `${fmtMVR(p)} → bank account` },
          { label: 'Repayment', value: 'Borrower repays principal + interest (interest is Other Income)' },
        ]}
      />
      <Actions busy={busy} onDone={onDone} onDraft={() => valid && submit(payload(), true, onDone)} onPost={() => valid && submit(payload(), false, onDone)} />
      {!valid ? <p className="text-right text-[11px] text-muted-foreground">Borrower, principal and paying account are required.</p> : null}
    </div>
  );
}

export function LoanRepaymentForm({ onDone, loanId, direction, loanNo }: EntryFormProps & { loanId?: string; direction?: string; loanNo?: string }) {
  const { busy, submit } = useEntrySubmit('LOAN_REPAYMENT');
  const [id, setId] = useState(loanId ?? '');
  const [date, setDate] = useState(today());
  const [principal, setPrincipal] = useState('');
  const [interest, setInterest] = useState('');
  const [bank, setBank] = useState('');
  const [reference, setReference] = useState('');
  const [cur, setCur] = useState('MVR');
  const [rate, setRate] = useState('');
  const payload = () => ({ loanId: id, date: new Date(date), principalCents: centsOf(principal) ?? 0, interestCents: centsOf(interest) ?? 0, bankAccountId: bank, reference, currency: cur, fxRateBp: rateBpOf(rate) });
  const valid = !!id && (centsOf(principal) ?? 0) + (centsOf(interest) ?? 0) > 0 && !!bank;
  return (
    <div className="space-y-3">
      {loanId ? (
        <p className="rounded-lg border p-2 text-xs">
          Repaying <span className="font-semibold">{loanNo}</span> ({direction === 'RECEIVABLE' ? 'money owed to SFG' : 'money SFG owes'}).
        </p>
      ) : null}
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <FieldLabel>Date</FieldLabel>
          <DateInput value={date} onChange={setDate} />
        </div>
        <BankPicker value={bank} onChange={setBank} label="Bank account" />
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <FieldLabel hint="Never an operating expense — it reduces the loan.">Principal portion</FieldLabel>
          <MoneyInput value={principal} onChange={setPrincipal} />
        </div>
        <div>
          <FieldLabel hint="Interest expense (payable) or interest income (receivable).">Interest portion</FieldLabel>
          <MoneyInput value={interest} onChange={setInterest} />
        </div>
      </div>
      <div>
        <FieldLabel>Reference</FieldLabel>
        <Input value={reference} onChange={(e) => setReference(e.target.value)} />
      </div>
      <CurrencyPicker value={cur} onChange={setCur} rate={rate} onRate={setRate} />
      <ReviewRow
        items={[
          { label: 'Principal', value: `${fmtMVR(centsOf(principal) ?? 0)} → loan balance` },
          { label: 'Interest', value: `${fmtMVR(centsOf(interest) ?? 0)} → interest expense / income` },
        ]}
      />
      <Actions busy={busy} onDone={onDone} onDraft={() => valid && submit(payload(), true, onDone)} onPost={() => valid && submit(payload(), false, onDone)} />
      {!valid ? <p className="text-right text-[11px] text-muted-foreground">Loan, amounts and account are required.</p> : null}
    </div>
  );
}

// ================= BANK OPS =================
// A bank op between accounts of DIFFERENT currencies is an explicit currency
// exchange: a rate field appears (blank = latest saved rate) and the FX
// difference posts to 4210. amountCents is always in the FROM account's currency.
function ExchangeRateField({ rate, onRate, fromCur, toCur }: { rate: string; onRate: (v: string) => void; fromCur: string; toCur: string }) {
  const { data } = useApi<{ rates: { id: string; date: string; rateBp: number }[] }>('/api/fx?view=rates');
  const latest = data?.rates?.[0];
  return (
    <div>
      <FieldLabel hint={`This is a currency exchange (${fromCur} → ${toCur}). The amount is in ${fromCur}; the rate converts it to ${toCur}. Leave the rate blank to use the latest saved rate.`}>
        Exchange rate (MVR per 1 USD)
      </FieldLabel>
      <Input value={rate} onChange={(e) => onRate(e.target.value)} placeholder={latest ? (latest.rateBp / 10000).toFixed(4) : 'e.g. 15.42'} inputMode="decimal" />
    </div>
  );
}

export function DepositForm({ onDone }: EntryFormProps) {
  const ctx = useAppCtx((s) => s.ctx);
  const { busy, submit } = useEntrySubmit('BANK_DEPOSIT');
  const [date, setDate] = useState(today());
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [rate, setRate] = useState('');
  const accounts = ctx?.bankAccounts ?? [];
  const fromAcc = accounts.find((b) => b.id === from);
  const toAcc = accounts.find((b) => b.id === to);
  const cross = !!fromAcc && !!toAcc && fromAcc.currency !== toAcc.currency;
  const payload = () => ({ date: new Date(date), fromBankAccountId: from, toBankAccountId: to, amountCents: centsOf(amount) ?? 0, fxRateBp: cross ? rateBpOf(rate) : undefined });
  const valid = !!from && !!to && from !== to && (centsOf(amount) ?? 0) > 0 && (!cross || rateBpOf(rate) !== undefined || !rate.trim());
  const cash = accounts.filter((b) => b.type === 'CASH');
  const banks = accounts.filter((b) => b.type === 'BANK');
  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-3">
        <div>
          <FieldLabel>Date</FieldLabel>
          <DateInput value={date} onChange={setDate} />
        </div>
        <div>
          <FieldLabel>From (cash)</FieldLabel>
          <OptionsSelect value={from} onChange={setFrom} options={cash.map((b) => ({ value: b.id, label: b.name }))} />
        </div>
        <div>
          <FieldLabel>Into (bank)</FieldLabel>
          <OptionsSelect value={to} onChange={setTo} options={banks.map((b) => ({ value: b.id, label: b.name }))} />
        </div>
      </div>
      <div>
        <FieldLabel hint={cross ? `Amount in ${fromAcc?.currency} — the money leaving the cash account.` : undefined}>Amount</FieldLabel>
        <MoneyInput value={amount} onChange={setAmount} />
      </div>
      {cross ? <ExchangeRateField rate={rate} onRate={setRate} fromCur={fromAcc?.currency ?? ''} toCur={toAcc?.currency ?? ''} /> : null}
      <ReviewRow items={[{ label: 'Entry', value: cross ? `currency exchange — USD sold/bought at the chosen rate, FX difference to 4210` : `dr Bank / cr Cash — money moves to the bank` }]} />
      <Actions busy={busy} onDone={onDone} onDraft={() => valid && submit(payload(), true, onDone)} onPost={() => valid && submit(payload(), false, onDone)} />
    </div>
  );
}

export function WithdrawalForm({ onDone }: EntryFormProps) {
  const ctx = useAppCtx((s) => s.ctx);
  const { busy, submit } = useEntrySubmit('BANK_WITHDRAWAL');
  const [date, setDate] = useState(today());
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [rate, setRate] = useState('');
  const accounts = ctx?.bankAccounts ?? [];
  const fromAcc = accounts.find((b) => b.id === from);
  const toAcc = accounts.find((b) => b.id === to);
  const cross = !!fromAcc && !!toAcc && fromAcc.currency !== toAcc.currency;
  const payload = () => ({ date: new Date(date), fromBankAccountId: from, toBankAccountId: to, amountCents: centsOf(amount) ?? 0, fxRateBp: cross ? rateBpOf(rate) : undefined });
  const valid = !!from && !!to && from !== to && (centsOf(amount) ?? 0) > 0 && (!cross || rateBpOf(rate) !== undefined || !rate.trim());
  const cash = accounts.filter((b) => b.type === 'CASH');
  const banks = accounts.filter((b) => b.type === 'BANK');
  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-3">
        <div>
          <FieldLabel>Date</FieldLabel>
          <DateInput value={date} onChange={setDate} />
        </div>
        <div>
          <FieldLabel>From (bank)</FieldLabel>
          <OptionsSelect value={from} onChange={setFrom} options={banks.map((b) => ({ value: b.id, label: b.name }))} />
        </div>
        <div>
          <FieldLabel>To (cash)</FieldLabel>
          <OptionsSelect value={to} onChange={setTo} options={cash.map((b) => ({ value: b.id, label: b.name }))} />
        </div>
      </div>
      <div>
        <FieldLabel hint={cross ? `Amount in ${fromAcc?.currency} — the money leaving the bank account.` : undefined}>Amount</FieldLabel>
        <MoneyInput value={amount} onChange={setAmount} />
      </div>
      {cross ? <ExchangeRateField rate={rate} onRate={setRate} fromCur={fromAcc?.currency ?? ''} toCur={toAcc?.currency ?? ''} /> : null}
      <ReviewRow items={[{ label: 'Entry', value: cross ? 'currency exchange — USD sold/bought at the chosen rate, FX difference to 4210' : 'dr Cash / cr Bank — money withdrawn to hand' }]} />
      <Actions busy={busy} onDone={onDone} onDraft={() => valid && submit(payload(), true, onDone)} onPost={() => valid && submit(payload(), false, onDone)} />
    </div>
  );
}

export function TransferForm({ onDone }: EntryFormProps) {
  const ctx = useAppCtx((s) => s.ctx);
  const { busy, submit } = useEntrySubmit('TRANSFER');
  const [date, setDate] = useState(today());
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [rate, setRate] = useState('');
  const accounts = ctx?.bankAccounts ?? [];
  const fromAcc = accounts.find((b) => b.id === from);
  const toAcc = accounts.find((b) => b.id === to);
  const cross = !!fromAcc && !!toAcc && fromAcc.currency !== toAcc.currency;
  const payload = () => ({ date: new Date(date), fromBankAccountId: from, toBankAccountId: to, amountCents: centsOf(amount) ?? 0, fxRateBp: cross ? rateBpOf(rate) : undefined });
  const valid = !!from && !!to && from !== to && (centsOf(amount) ?? 0) > 0 && (!cross || rateBpOf(rate) !== undefined || !rate.trim());
  const banks = accounts.filter((b) => b.type === 'BANK');
  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <FieldLabel>Date</FieldLabel>
          <DateInput value={date} onChange={setDate} />
        </div>
        <div>
          <FieldLabel hint={cross ? `Amount in ${fromAcc?.currency} — the money leaving the paying account.` : undefined}>Amount</FieldLabel>
          <MoneyInput value={amount} onChange={setAmount} />
        </div>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <FieldLabel>From bank</FieldLabel>
          <OptionsSelect value={from} onChange={setFrom} options={banks.map((b) => ({ value: b.id, label: b.name }))} />
        </div>
        <div>
          <FieldLabel>To bank</FieldLabel>
          <OptionsSelect value={to} onChange={setTo} options={banks.map((b) => ({ value: b.id, label: b.name }))} />
        </div>
      </div>
      {cross ? <ExchangeRateField rate={rate} onRate={setRate} fromCur={fromAcc?.currency ?? ''} toCur={toAcc?.currency ?? ''} /> : null}
      <ReviewRow items={[{ label: 'Entry', value: cross ? 'currency exchange — USD sold/bought at the chosen rate, FX difference to 4210' : 'dr receiving bank / cr paying bank — internal transfer (excluded from cash flow)' }]} />
      <Actions busy={busy} onDone={onDone} onDraft={() => valid && submit(payload(), true, onDone)} onPost={() => valid && submit(payload(), false, onDone)} />
    </div>
  );
}

export function BankChargeForm({ onDone }: EntryFormProps) {
  const { busy, submit } = useEntrySubmit('BANK_CHARGE');
  const [date, setDate] = useState(today());
  const [bank, setBank] = useState('');
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [cur, setCur] = useState('MVR');
  const [rate, setRate] = useState('');
  const payload = () => ({ date: new Date(date), bankAccountId: bank, amountCents: centsOf(amount) ?? 0, description, currency: cur, fxRateBp: rateBpOf(rate) });
  const valid = !!bank && (centsOf(amount) ?? 0) > 0 && (cur !== 'USD' || rateBpOf(rate) !== undefined || !rate.trim());
  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-3">
        <div>
          <FieldLabel>Date</FieldLabel>
          <DateInput value={date} onChange={setDate} />
        </div>
        <BankPicker value={bank} onChange={setBank} label="Charged on" />
        <div>
          <FieldLabel>Amount</FieldLabel>
          <MoneyInput value={amount} onChange={setAmount} />
        </div>
      </div>
      <CurrencyPicker value={cur} onChange={setCur} rate={rate} onRate={setRate} label="Charge currency" />
      <div>
        <FieldLabel>Description</FieldLabel>
        <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. SMS fee, annual card fee" />
      </div>
      <ReviewRow items={[{ label: 'Entry', value: 'dr Administration (5080) / cr Bank — fee recorded from the statement' }]} />
      <Actions busy={busy} onDone={onDone} onDraft={() => valid && submit(payload(), true, onDone)} onPost={() => valid && submit(payload(), false, onDone)} />
    </div>
  );
}

export function BankInterestForm({ onDone }: EntryFormProps) {
  const { busy, submit } = useEntrySubmit('BANK_INTEREST');
  const [date, setDate] = useState(today());
  const [bank, setBank] = useState('');
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [cur, setCur] = useState('MVR');
  const [rate, setRate] = useState('');
  const payload = () => ({ date: new Date(date), bankAccountId: bank, amountCents: centsOf(amount) ?? 0, description, currency: cur, fxRateBp: rateBpOf(rate) });
  const valid = !!bank && (centsOf(amount) ?? 0) > 0 && (cur !== 'USD' || rateBpOf(rate) !== undefined || !rate.trim());
  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-3">
        <div>
          <FieldLabel>Date</FieldLabel>
          <DateInput value={date} onChange={setDate} />
        </div>
        <BankPicker value={bank} onChange={setBank} label="Credited on" />
        <div>
          <FieldLabel>Amount</FieldLabel>
          <MoneyInput value={amount} onChange={setAmount} />
        </div>
      </div>
      <CurrencyPicker value={cur} onChange={setCur} rate={rate} onRate={setRate} label="Interest currency" />
      <div>
        <FieldLabel>Description</FieldLabel>
        <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. savings profit share" />
      </div>
      <ReviewRow items={[{ label: 'Entry', value: 'dr Bank / cr Other Income (4200) — interest earned' }]} />
      <Actions busy={busy} onDone={onDone} onDraft={() => valid && submit(payload(), true, onDone)} onPost={() => valid && submit(payload(), false, onDone)} />
    </div>
  );
}

// ================= CAPITAL =================
export function CapitalForm({ onDone }: EntryFormProps) {
  const { busy, submit } = useEntrySubmit('CAPITAL_CONTRIBUTION');
  const [date, setDate] = useState(today());
  const [bank, setBank] = useState('');
  const [amount, setAmount] = useState('');
  const [equity, setEquity] = useState('3000');
  const [description, setDescription] = useState('');
  const payload = () => ({ date: new Date(date), bankAccountId: bank, amountCents: centsOf(amount) ?? 0, equityAccountId: equity, description });
  const valid = !!bank && (centsOf(amount) ?? 0) > 0;
  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <FieldLabel>Date</FieldLabel>
          <DateInput value={date} onChange={setDate} />
        </div>
        <BankPicker value={bank} onChange={setBank} label="Funds received into" />
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <FieldLabel>Amount</FieldLabel>
          <MoneyInput value={amount} onChange={setAmount} />
        </div>
        <div>
          <FieldLabel>Equity account</FieldLabel>
          <OptionsSelect
            value={equity}
            onChange={setEquity}
            options={[
              { value: '3000', label: "3000 — Owner's capital" },
              { value: '3010', label: '3010 — Additional contributions' },
            ]}
          />
        </div>
      </div>
      <div>
        <FieldLabel>Description</FieldLabel>
        <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. owner capital injection" />
      </div>
      <ReviewRow items={[{ label: 'Entry', value: `dr Bank / cr ${equity === '3000' ? "Owner's Capital" : 'Additional Contributions'}` }]} />
      <Actions busy={busy} onDone={onDone} onDraft={() => valid && submit(payload(), true, onDone)} onPost={() => valid && submit(payload(), false, onDone)} />
    </div>
  );
}

export function WithdrawalOwnerForm({ onDone }: EntryFormProps) {
  const { busy, submit } = useEntrySubmit('OWNERS_WITHDRAWAL');
  const [date, setDate] = useState(today());
  const [bank, setBank] = useState('');
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const payload = () => ({ date: new Date(date), bankAccountId: bank, amountCents: centsOf(amount) ?? 0, description });
  const valid = !!bank && (centsOf(amount) ?? 0) > 0;
  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-3">
        <div>
          <FieldLabel>Date</FieldLabel>
          <DateInput value={date} onChange={setDate} />
        </div>
        <BankPicker value={bank} onChange={setBank} label="Paid from" />
        <div>
          <FieldLabel>Amount</FieldLabel>
          <MoneyInput value={amount} onChange={setAmount} />
        </div>
      </div>
      <div>
        <FieldLabel>Description</FieldLabel>
        <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. household expenses" />
      </div>
      <ReviewRow items={[{ label: 'Entry', value: "dr Owner's Drawings (3200) / cr Bank — reduces equity, never an expense" }]} />
      <Actions busy={busy} onDone={onDone} onDraft={() => valid && submit(payload(), true, onDone)} onPost={() => valid && submit(payload(), false, onDone)} />
    </div>
  );
}

// ================= ASSET PURCHASE =================
export function AssetPurchaseForm({ onDone }: EntryFormProps) {
  const ctx = useAppCtx((s) => s.ctx);
  const { busy, submit } = useEntrySubmit('ASSET_PURCHASE');
  const [date, setDate] = useState(today());
  const [name, setName] = useState('');
  const [category, setCategory] = useState('EQUIPMENT');
  const [cost, setCost] = useState('');
  const [life, setLife] = useState('60');
  const [residual, setResidual] = useState('');
  const [paidNow, setPaidNow] = useState('');
  const [bank, setBank] = useState('');
  const [supplier, setSupplier] = useState('');
  const [notes, setNotes] = useState('');
  const [division, setDivision] = useState('');
  const [scope, setScope] = useState('DIVISION');
  const c = centsOf(cost) ?? 0;
  const paid = Math.min(centsOf(paidNow) ?? c, c);
  const credit = c - paid;
  const monthly = Math.round((c - (centsOf(residual) ?? 0)) / (parseInt(life, 10) || 60));
  const payload = () => ({
    date: new Date(date),
    name: name.trim(),
    category,
    costCents: c,
    usefulLifeMonths: parseInt(life, 10) || 60,
    residualCents: centsOf(residual) ?? 0,
    paidNowCents: paid,
    bankAccountId: paid > 0 ? bank || undefined : null,
    supplierId: credit > 0 ? supplier || undefined : undefined,
    divisionId: scope === 'DIVISION' ? division || null : null,
    notes,
  });
  const valid = name.trim().length > 0 && c > 0 && (paid === 0 || !!bank) && (credit === 0 || !!supplier);
  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <FieldLabel>Asset name</FieldLabel>
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Deep freezer 1200L" />
        </div>
        <div>
          <FieldLabel>Category</FieldLabel>
          <select className="h-9 w-full rounded-md border bg-transparent px-2 text-sm" value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="VESSEL">Fishing vessel (1400)</option>
            <option value="DINGHY">Dinghy (1410)</option>
            <option value="REFRIGERATION">Refrigeration (1420)</option>
            <option value="EQUIPMENT">Other equipment (1430)</option>
            <option value="OTHER">Other fixed asset (1450)</option>
          </select>
        </div>
      </div>
      <div className="grid gap-2 sm:grid-cols-3">
        <div>
          <FieldLabel>Cost</FieldLabel>
          <MoneyInput value={cost} onChange={setCost} />
        </div>
        <div>
          <FieldLabel>Useful life (months)</FieldLabel>
          <Input className="tabular" inputMode="numeric" value={life} onChange={(e) => setLife(e.target.value)} />
        </div>
        <div>
          <FieldLabel hint="Value left at end of life.">Residual value</FieldLabel>
          <MoneyInput value={residual} onChange={setResidual} />
        </div>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <FieldLabel hint="Leave blank to pay in full now.">Paid now</FieldLabel>
          <MoneyInput value={paidNow} onChange={setPaidNow} placeholder={fmtMVR(c)} />
        </div>
        <BankPicker value={bank} onChange={setBank} label="Paid from" />
      </div>
      {credit > 0 ? (
        <div>
          <FieldLabel>Supplier for the balance</FieldLabel>
          <OptionsSelect value={supplier} onChange={setSupplier} options={supplierOptions(ctx)} />
        </div>
      ) : null}
      <DivisionPicker value={division} onChange={setDivision} scope={scope} onScope={setScope} />
      <Notes value={notes} onChange={setNotes} placeholder="Model, serial, condition" />
      <ReviewRow
        items={[
          { label: 'Debit', value: `${fmtMVR(c)} → fixed asset account by category` },
          { label: 'Monthly depreciation', value: fmtMVR(monthly) },
          { label: 'Paid / credit', value: `${fmtMVR(paid)} / ${fmtMVR(credit)}` },
        ]}
      />
      <Actions busy={busy} onDone={onDone} onDraft={() => valid && submit(payload(), true, onDone)} onPost={() => valid && submit(payload(), false, onDone)} />
      {!valid ? <p className="text-right text-[11px] text-muted-foreground">Name, cost and payment details are required.</p> : null}
    </div>
  );
}

// ================= SPOILAGE / ADJUSTMENT =================
export function SpoilageForm({ onDone }: EntryFormProps) {
  const ctx = useAppCtx((s) => s.ctx);
  const { busy, submit } = useEntrySubmit('INVENTORY_SPOILAGE');
  const [date, setDate] = useState(today());
  const [speciesId, setSpeciesId] = useState('');
  const [weight, setWeight] = useState('');
  const [notes, setNotes] = useState('');
  const payload = () => ({ date: new Date(date), speciesId, weightG: gramsOf(weight) ?? 0, notes });
  const valid = !!speciesId && (gramsOf(weight) ?? 0) > 0;
  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-3">
        <div>
          <FieldLabel>Date</FieldLabel>
          <DateInput value={date} onChange={setDate} />
        </div>
        <div>
          <FieldLabel>Species</FieldLabel>
          <OptionsSelect value={speciesId} onChange={setSpeciesId} options={speciesOptions(ctx)} />
        </div>
        <div>
          <FieldLabel>Spoiled weight</FieldLabel>
          <KgInput value={weight} onChange={setWeight} />
        </div>
      </div>
      <Notes value={notes} onChange={setNotes} placeholder="Cause — ice failure, transit damage…" />
      <ReviewRow items={[{ label: 'Entry', value: 'Stock written off at weighted-average cost → Other Operating Expenses' }]} />
      <Actions busy={busy} onDone={onDone} onDraft={() => valid && submit(payload(), true, onDone)} onPost={() => valid && submit(payload(), false, onDone)} />
    </div>
  );
}

export function AdjustmentForm({ onDone }: EntryFormProps) {
  const ctx = useAppCtx((s) => s.ctx);
  const { busy, submit } = useEntrySubmit('INVENTORY_ADJUSTMENT');
  const [date, setDate] = useState(today());
  const [speciesId, setSpeciesId] = useState('');
  const [direction, setDirection] = useState<'IN' | 'OUT'>('IN');
  const [weight, setWeight] = useState('');
  const [unitCost, setUnitCost] = useState('');
  const [memo, setMemo] = useState('');
  const payload = () => ({ date: new Date(date), speciesId, direction, weightG: gramsOf(weight) ?? 0, unitCostCents: centsOf(unitCost) ?? 0, memo });
  const valid = !!speciesId && (gramsOf(weight) ?? 0) > 0 && (centsOf(unitCost) ?? 0) > 0;
  return (
    <div className="space-y-3">
      <p className="rounded-lg border bg-muted/40 p-2 text-xs">
        Stock corrections post at the unit cost you specify. A value-neutral correction uses the current average cost shown in Inventory. Increases
        credit Cost of Fish Sold; decreases debit Other Operating Expenses.
      </p>
      <div className="grid gap-2 sm:grid-cols-4">
        <div>
          <FieldLabel>Date</FieldLabel>
          <DateInput value={date} onChange={setDate} />
        </div>
        <div>
          <FieldLabel>Species</FieldLabel>
          <OptionsSelect value={speciesId} onChange={setSpeciesId} options={speciesOptions(ctx)} />
        </div>
        <div>
          <FieldLabel>Direction</FieldLabel>
          <OptionsSelect value={direction} onChange={(v) => setDirection(v as 'IN' | 'OUT')} options={[{ value: 'IN', label: 'Increase (+)' }, { value: 'OUT', label: 'Decrease (−)' }]} />
        </div>
        <div>
          <FieldLabel>Weight</FieldLabel>
          <KgInput value={weight} onChange={setWeight} />
        </div>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <FieldLabel>Unit cost (per kg)</FieldLabel>
          <MoneyInput value={unitCost} onChange={setUnitCost} />
        </div>
        <div>
          <FieldLabel>Reason</FieldLabel>
          <Input value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="e.g. scale correction" />
        </div>
      </div>
      <Actions busy={busy} onDone={onDone} onDraft={() => valid && submit(payload(), true, onDone)} onPost={() => valid && submit(payload(), false, onDone)} />
    </div>
  );
}

// ================= dialog wrapper for reuse in other modules =================
export function EntryDialog({
  trigger,
  title,
  description,
  children,
}: {
  trigger: React.ReactNode;
  title: string;
  description?: string;
  children: (close: () => void) => React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <span onClick={() => setOpen(true)}>{trigger}</span>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto sfg-scroll">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
          </DialogHeader>
          {children(() => setOpen(false))}
        </DialogContent>
      </Dialog>
    </>
  );
}
