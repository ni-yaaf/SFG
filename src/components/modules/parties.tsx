'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { api, useApi } from '@/lib/api-client';
import { EmptyState, InlineSpinner, Money, SectionCard, StatusBadge } from '@/components/shared';
import { fmtDate } from '@/lib/dates';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { EntryDialog, CustomerPaymentForm, SupplierPaymentForm } from './daily-entry/entry-forms';
import { fmtMVR } from '@/lib/money';

// SFG — customers & suppliers with live balances.

export function PartiesModule() {
  const { data: custData, loading: custLoading, refresh: refreshCust } = useApi<{ rows: { id: string; code: string; name: string; type: string; phone: string; balanceCents: number; agentOutstandingCents: number }[] }>('/api/customers');
  const { data: supData, loading: supLoading, refresh: refreshSup } = useApi<{ rows: { id: string; code: string; name: string; phone: string; balanceCents: number }[] }>('/api/suppliers');
  const [tab, setTab] = useState('customers');
  const [newName, setNewName] = useState('');
  const [newType, setNewType] = useState('LOCAL');

  const arTotal = (custData?.rows ?? []).reduce((s, c) => s + Math.max(c.balanceCents, 0), 0);
  const apTotal = (supData?.rows ?? []).reduce((s, x) => s + Math.max(x.balanceCents, 0), 0);

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <SectionCard title="Accounts receivable"><p className="text-lg font-semibold tabular">{fmtMVR(arTotal)}</p></SectionCard>
        <SectionCard title="Accounts payable"><p className="text-lg font-semibold tabular">{fmtMVR(apTotal)}</p></SectionCard>
        <SectionCard title="Parties"><p className="text-lg font-semibold tabular">{(custData?.rows.length ?? 0) + (supData?.rows.length ?? 0)}</p></SectionCard>
      </div>

      <SectionCard
        title="Customers & suppliers"
        description="Balances are derived from the AR/AP subledgers — never stored separately."
        action={
          <div className="flex flex-wrap gap-2">
            <EntryDialog trigger={<Button size="sm">Customer payment</Button>} title="Record a customer payment">
              {(close) => <CustomerPaymentForm onDone={() => { close(); void refreshCust(); }} />}
            </EntryDialog>
            <EntryDialog trigger={<Button size="sm" variant="outline">Supplier payment</Button>} title="Record a supplier payment">
              {(close) => <SupplierPaymentForm onDone={() => { close(); void refreshSup(); }} />}
            </EntryDialog>
          </div>
        }
      >
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList>
            <TabsTrigger value="customers">Customers ({custData?.rows.length ?? 0})</TabsTrigger>
            <TabsTrigger value="suppliers">Suppliers ({supData?.rows.length ?? 0})</TabsTrigger>
          </TabsList>
          <TabsContent value="customers" className="pt-3 space-y-3">
            <div className="flex gap-2">
              <Input placeholder="New customer name…" value={newName} onChange={(e) => setNewName(e.target.value)} />
              <select className="h-9 rounded-md border bg-transparent px-2 text-sm" value={newType} onChange={(e) => setNewType(e.target.value)}>
                <option value="LOCAL">Local</option>
                <option value="WHOLESALE">Wholesale</option>
                <option value="AGENT">Agent (Malé)</option>
              </select>
              <Button
                size="sm"
                onClick={async () => {
                  if (!newName.trim()) return;
                  try {
                    await api.post('/api/customers', { name: newName.trim(), type: newType });
                    toast.success('Customer added.');
                    setNewName('');
                    void refreshCust();
                  } catch (e) {
                    toast.error(e instanceof Error ? e.message : 'Failed.');
                  }
                }}
              >
                Add
              </Button>
            </div>
            {custLoading && !custData ? (
              <InlineSpinner />
            ) : (custData?.rows ?? []).length === 0 ? (
              <EmptyState title="No customers yet" />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b text-left text-muted-foreground">
                      <th className="p-2 font-medium">Code</th>
                      <th className="p-2 font-medium">Name</th>
                      <th className="p-2 font-medium">Type</th>
                      <th className="p-2 font-medium">Phone</th>
                      <th className="p-2 text-right font-medium">AR balance</th>
                      <th className="p-2 text-right font-medium">Agent settlements</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(custData?.rows ?? []).map((c) => (
                      <tr key={c.id} className="border-b">
                        <td className="p-2">{c.code}</td>
                        <td className="p-2">{c.name}</td>
                        <td className="p-2">{c.type.toLowerCase()}</td>
                        <td className="p-2">{c.phone || '—'}</td>
                        <td className="p-2 text-right"><Money cents={c.balanceCents} colored /></td>
                        <td className="p-2 text-right">{c.agentOutstandingCents > 0 ? <Money cents={c.agentOutstandingCents} /> : <span className="text-muted-foreground">—</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </TabsContent>
          <TabsContent value="suppliers" className="pt-3 space-y-3">
            <div className="flex gap-2">
              <Input placeholder="New supplier name…" value={newName} onChange={(e) => setNewName(e.target.value)} />
              <Button
                size="sm"
                onClick={async () => {
                  if (!newName.trim()) return;
                  try {
                    await api.post('/api/suppliers', { name: newName.trim() });
                    toast.success('Supplier added.');
                    setNewName('');
                    void refreshSup();
                  } catch (e) {
                    toast.error(e instanceof Error ? e.message : 'Failed.');
                  }
                }}
              >
                Add
              </Button>
            </div>
            {supLoading && !supData ? (
              <InlineSpinner />
            ) : (supData?.rows ?? []).length === 0 ? (
              <EmptyState title="No suppliers yet" />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b text-left text-muted-foreground">
                      <th className="p-2 font-medium">Code</th>
                      <th className="p-2 font-medium">Name</th>
                      <th className="p-2 font-medium">Phone</th>
                      <th className="p-2 text-right font-medium">AP balance</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(supData?.rows ?? []).map((s) => (
                      <tr key={s.id} className="border-b">
                        <td className="p-2">{s.code}</td>
                        <td className="p-2">{s.name}</td>
                        <td className="p-2">{s.phone || '—'}</td>
                        <td className="p-2 text-right"><Money cents={s.balanceCents} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </TabsContent>
        </Tabs>
      </SectionCard>
    </div>
  );
}
