'use client';

import { useState } from 'react';
import { useApi } from '@/lib/api-client';
import { EmptyState, InlineSpinner, Money, SectionCard, StatusBadge, Kg } from '@/components/shared';
import { fmtDate } from '@/lib/dates';
import { Button } from '@/components/ui/button';
import { EntryDialog, FishSaleForm, CustomerPaymentForm } from './daily-entry/entry-forms';
import { fmtMVR } from '@/lib/money';

// SFG — sales register with open credit tracking and quick entry forms.

interface SaleRow {
  id: string;
  saleNo: string;
  date: string;
  customerName: string;
  channel: string;
  status: string;
  totalCents: number;
  receivedCents: number;
  onCreditCents: number;
  allocatedCents: number;
  openCents: number;
  dueDate: string | null;
  invoice: { invoiceNo: string; status: string } | null;
  txRef: string | null;
  lines: { speciesName: string; weightG: number; unitPriceCents: number; lineTotalCents: number }[];
}

export function SalesModule() {
  const [tab, setTab] = useState('POSTED');
  const { data, loading, refresh } = useApi<{ rows: SaleRow[] }>(`/api/sales?status=${tab}`, [tab]);
  const rows = data?.rows ?? [];
  const openTotal = rows.reduce((s, r) => s + Math.max(r.openCents, 0), 0);
  const revenue = rows.reduce((s, r) => s + r.totalCents, 0);

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <SectionCard title="Sales value"><p className="text-lg font-semibold tabular">{fmtMVR(revenue)}</p></SectionCard>
        <SectionCard title="Open credit"><p className="text-lg font-semibold tabular">{fmtMVR(openTotal)}</p></SectionCard>
        <SectionCard title="Count"><p className="text-lg font-semibold tabular">{rows.length}</p></SectionCard>
      </div>

      <SectionCard
        title="Sales"
        description="Local, wholesale and credit sales. Inventory and COGS update automatically; credit parts land in Accounts Receivable."
        action={
          <div className="flex flex-wrap gap-2">
            <EntryDialog
              trigger={<Button size="sm">New sale</Button>}
              title="Record a fish sale"
              description="Weights and prices per species; money received now vs on credit; optional invoice."
            >
              {(close) => <FishSaleForm onDone={() => { close(); void refresh(); }} />}
            </EntryDialog>
            <EntryDialog
              trigger={<Button size="sm" variant="outline">Customer payment</Button>}
              title="Record a customer payment"
              description="Applied FIFO against open credit sales and invoices."
            >
              {(close) => <CustomerPaymentForm onDone={() => { close(); void refresh(); }} />}
            </EntryDialog>
          </div>
        }
      >
        <div className="mb-3 flex gap-2">
          {['POSTED', 'DRAFT', 'ALL'].map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`rounded-full border px-3 py-1 text-xs transition ${tab === t ? 'border-[color:var(--gold)] bg-[color:var(--gold-soft)]/60 font-medium' : 'hover:border-[color:var(--gold)]/50'}`}
            >
              {t === 'ALL' ? 'All' : t === 'POSTED' ? 'Posted' : 'Drafts'}
            </button>
          ))}
        </div>
        {loading && !data ? (
          <InlineSpinner />
        ) : rows.length === 0 ? (
          <EmptyState title="No sales yet" hint="Record your first sale, or load the demo dataset from Settings." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="p-2 font-medium">Sale</th>
                  <th className="p-2 font-medium">Date</th>
                  <th className="p-2 font-medium">Customer</th>
                  <th className="p-2 font-medium">Species</th>
                  <th className="p-2 text-right font-medium">Total</th>
                  <th className="p-2 text-right font-medium">Open</th>
                  <th className="p-2 font-medium">Due</th>
                  <th className="p-2 font-medium">Invoice</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((s) => (
                  <tr key={s.id} className="border-b align-top">
                    <td className="p-2 whitespace-nowrap">{s.saleNo}</td>
                    <td className="p-2 whitespace-nowrap tabular">{fmtDate(s.date)}</td>
                    <td className="p-2">{s.customerName}<span className="block text-[10px] text-muted-foreground">{s.channel.toLowerCase()}</span></td>
                    <td className="p-2 max-w-56">
                      {s.lines.map((l, i) => (
                        <p key={i} className="whitespace-nowrap">{l.speciesName}: <Kg grams={l.weightG} /> @ {fmtMVR(l.unitPriceCents)}/kg</p>
                      ))}
                    </td>
                    <td className="p-2 text-right"><Money cents={s.totalCents} /></td>
                    <td className="p-2 text-right">{s.openCents > 0 ? <Money cents={s.openCents} /> : <span className="text-muted-foreground">—</span>}</td>
                    <td className="p-2 tabular">{s.dueDate ? fmtDate(s.dueDate) : '—'}</td>
                    <td className="p-2">{s.invoice ? <span>{s.invoice.invoiceNo} <StatusBadge status={s.invoice.status} /></span> : <span className="text-muted-foreground">—</span>}</td>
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
