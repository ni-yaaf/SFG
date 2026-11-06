'use client';

import { useEffect, useState } from 'react';
import { useApi } from '@/lib/api-client';
import { useNav } from '@/store/nav';
import { EmptyState, InlineSpinner, Money, SectionCard, StatCard, StatusBadge } from '@/components/shared';
import { fmtDate, monthName } from '@/lib/dates';
import { fmtMVR } from '@/lib/money';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Legend, Line, LineChart, Pie, PieChart,
  ResponsiveContainer, Tooltip as RTooltip, XAxis, YAxis,
} from 'recharts';

// SFG — executive dashboard + Financial Control Centre. Every metric is
// computed live from posted journal entries.

interface DashboardData {
  period: { label: string; from: string; to: string };
  kpis: Record<string, number>;
  charts: {
    monthly: { month: string; revenue: number; expenses: number; profit: number }[];
    cashMonthly: { month: string; net: number }[];
    revenueByDivision: { name: string; value: number; net: number }[];
    expenseBreakdown: { name: string; value: number }[];
    salesPerformance: { byMonth: { month: string; count: number; revenue: number }[]; bySpecies: { name: string; kg: number; revenue: number }[] };
  };
  lists: {
    recentTransactions: { id: string; ref: string; date: string; type: string; description: string; amountCents: number; status: string }[];
    outstandingSettlements: { shipNo: string; agent: string; outstanding: number; dueDate: string | null; overdue: boolean }[];
    upcomingLoanRepayments: { dueDate: string; loanNo: string; counterparty: string; principal: number; interest: number; overdue: boolean }[];
  };
  controlCentre: { key: string; label: string; count: number; items: { label: string; detail: string; link: string }[] }[];
}

const PRESETS = [
  { id: 'this-month', label: 'This month' },
  { id: 'last-month', label: 'Last month' },
  { id: 'this-quarter', label: 'This quarter' },
  { id: 'this-year', label: 'This year' },
  { id: 'last-year', label: 'Last year' },
  { id: 'all', label: 'All time' },
];

const GOLD = 'var(--gold)';
const OLIVE = 'var(--olive)';
const NAVY = 'var(--primary)';
const RED = 'var(--destructive)';

const GROUP_LINKS: Record<string, string> = {
  ar: 'sales',
  agents: 'shipments',
  loans: 'loans',
  ap: 'parties',
  bank: 'bank',
  docs: 'documents',
  recurring: 'recurring',
  inventory: 'inventory',
};

export function DashboardModule({ params }: { params?: Record<string, unknown> }) {
  const go = useNav((s) => s.go);
  const [activePreset, setActivePreset] = useState('this-year');
  const { data, loading, error } = useApi<DashboardData>(`/api/dashboard?preset=${activePreset}`, [activePreset]);
  const { data: reminders } = useApi<{ calendar: { date: string; entries: { label: string; kind: string }[] }[] }>('/api/reminders');

  useEffect(() => {
    if (params?.scrollTo === 'calendar') {
      const el = document.getElementById('calendar');
      el?.scrollIntoView({ behavior: 'smooth' });
    } else if (params?.scrollTo === 'control-centre') {
      const el = document.getElementById('control-centre');
      el?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [params, data, reminders]);

  if (loading && !data) return <InlineSpinner label="Computing live figures from the ledger…" />;
  if (error) return <EmptyState title="Could not load the dashboard" hint={error} />;
  if (!data) return null;
  const k = data.kpis;
  const months = data.charts.monthly.map((m) => ({ ...m, label: monthName(m.month) }));
  const cashMonths = data.charts.cashMonthly.map((m) => ({ ...m, label: monthName(m.month) }));
  const empty = k.revenue === 0 && k.expenses === 0 && k.cash === 0 && k.inventoryValue === 0;

  return (
    <div className="space-y-4">
      {/* period filter */}
      <div className="flex flex-wrap items-center gap-2">
        {PRESETS.map((p) => (
          <button
            key={p.id}
            onClick={() => setActivePreset(p.id)}
            className={cn(
              'rounded-full border px-3 py-1 text-xs transition',
              activePreset === p.id ? 'border-[color:var(--gold)] bg-[color:var(--gold-soft)]/60 font-medium' : 'hover:border-[color:var(--gold)]/50'
            )}
          >
            {p.label}
          </button>
        ))}
        <span className="ml-auto text-xs text-muted-foreground">
          {data.period.label} · {fmtDate(data.period.from)} → {fmtDate(data.period.to)}
        </span>
      </div>

      {empty ? (
        <EmptyState
          title="No financial records yet"
          hint="Record your first entry in Daily Entry, or load the demo dataset from Settings to explore the system with sample data."
        />
      ) : null}

      {/* KPI grid */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <StatCard label="Revenue" cents={k.revenue} tone="gold" />
        <StatCard label="Expenses (incl. COGS)" cents={k.expenses} />
        <StatCard label="Gross profit" cents={k.grossProfit} tone="olive" />
        <StatCard label="Net profit" cents={k.netProfit} tone={k.netProfit >= 0 ? 'olive' : 'danger'} />
        <StatCard label="Cash on hand" cents={k.cash} hint={`Bank balances MVR ${(k.bankTotal / 100).toFixed(2)}`} />
        <StatCard label="Accounts receivable" cents={k.accountsReceivable} onClick={() => go('parties')} />
        <StatCard label="Accounts payable" cents={k.accountsPayable} onClick={() => go('parties')} />
        <StatCard label="Loans payable" cents={k.loansPayable} hint={`Loans receivable MVR ${(k.loansReceivable / 100).toFixed(2)}`} onClick={() => go('loans')} />
        <StatCard label="Inventory value" cents={k.inventoryValue} hint={`With agents (consignment) MVR ${(k.consignmentValue / 100).toFixed(2)}`} onClick={() => go('inventory')} />
        <StatCard label="Total assets" cents={k.totalAssets} onClick={() => go('statements')} />
        <StatCard label="Total liabilities" cents={k.totalLiabilities} onClick={() => go('statements')} />
        <StatCard label="Total equity" cents={k.equity} tone="navy" onClick={() => go('statements')} />
      </div>

      {/* charts */}
      <div className="grid gap-4 xl:grid-cols-2">
        <SectionCard title="Monthly revenue & expenses" description="Posted revenue against expenses including cost of fish sold.">
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={months}>
                <defs>
                  <linearGradient id="rev" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor={GOLD} stopOpacity={0.5} />
                    <stop offset="95%" stopColor={GOLD} stopOpacity={0.05} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" opacity={0.25} />
                <XAxis dataKey="label" fontSize={11} tickLine={false} />
                <YAxis fontSize={11} tickFormatter={(v) => `${(v / 100000).toFixed(0)}k`} tickLine={false} />
                <RTooltip formatter={(v: number) => fmtMVR(v)} contentStyle={{ fontSize: 12 }} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Area type="monotone" dataKey="revenue" name="Revenue" stroke={GOLD} fill="url(#rev)" strokeWidth={2} />
                <Line type="monotone" dataKey="expenses" name="Expenses" stroke={RED} strokeWidth={2} dot={false} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </SectionCard>

        <SectionCard title="Profit trend" description="Gross and net profit by month.">
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={months}>
                <CartesianGrid strokeDasharray="3 3" opacity={0.25} />
                <XAxis dataKey="label" fontSize={11} tickLine={false} />
                <YAxis fontSize={11} tickFormatter={(v) => `${(v / 100000).toFixed(0)}k`} tickLine={false} />
                <RTooltip formatter={(v: number) => fmtMVR(v)} contentStyle={{ fontSize: 12 }} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Line type="monotone" dataKey="profit" name="Net profit" stroke={OLIVE} strokeWidth={2} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </SectionCard>

        <SectionCard title="Cash flow" description="Net cash movement by month (all cash & bank accounts).">
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={cashMonths}>
                <CartesianGrid strokeDasharray="3 3" opacity={0.25} />
                <XAxis dataKey="label" fontSize={11} tickLine={false} />
                <YAxis fontSize={11} tickFormatter={(v) => `${(v / 100000).toFixed(0)}k`} tickLine={false} />
                <RTooltip formatter={(v: number) => fmtMVR(v)} contentStyle={{ fontSize: 12 }} />
                <Bar dataKey="net" name="Net cash" radius={[4, 4, 0, 0]}>
                  {cashMonths.map((m, i) => (
                    <Cell key={i} fill={m.net >= 0 ? OLIVE : RED} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </SectionCard>

        <SectionCard title="Revenue by division" description="Consolidated contribution per division (shared expenses allocated).">
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={data.charts.revenueByDivision.filter((d) => d.value > 0)}
                  dataKey="value"
                  nameKey="name"
                  innerRadius={55}
                  outerRadius={90}
                  paddingAngle={2}
                >
                  {data.charts.revenueByDivision.map((_, i) => (
                    <Cell key={i} fill={[GOLD, OLIVE, NAVY, 'var(--chart-4)', 'var(--chart-5)'][i % 5]} />
                  ))}
                </Pie>
                <RTooltip formatter={(v: number) => fmtMVR(v)} contentStyle={{ fontSize: 12 }} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
              </PieChart>
            </ResponsiveContainer>
          </div>
        </SectionCard>

        <SectionCard title="Expense breakdown" description="Largest cost categories in the period.">
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.charts.expenseBreakdown} layout="vertical" margin={{ left: 24 }}>
                <CartesianGrid strokeDasharray="3 3" opacity={0.25} />
                <XAxis type="number" fontSize={11} tickFormatter={(v) => `${(v / 100000).toFixed(0)}k`} />
                <YAxis type="category" dataKey="name" fontSize={11} width={140} />
                <RTooltip formatter={(v: number) => fmtMVR(v)} contentStyle={{ fontSize: 12 }} />
                <Bar dataKey="value" name="Amount" fill={NAVY} radius={[0, 4, 4, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </SectionCard>

        <SectionCard title="Sales performance by species" description="Revenue per species (kg on the label).">
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.charts.salesPerformance.bySpecies}>
                <CartesianGrid strokeDasharray="3 3" opacity={0.25} />
                <XAxis dataKey="name" fontSize={11} tickLine={false} />
                <YAxis fontSize={11} tickFormatter={(v) => `${(v / 100000).toFixed(0)}k`} tickLine={false} />
                <RTooltip
                  formatter={(v: number, n) => (n === 'revenue' ? fmtMVR(v) : `${(v / 1000).toFixed(0)} kg`)}
                  contentStyle={{ fontSize: 12 }}
                />
                <Bar dataKey="revenue" name="revenue" fill={GOLD} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </SectionCard>
      </div>

      {/* outstanding + upcoming */}
      <div className="grid gap-4 xl:grid-cols-3">
        <SectionCard title="Outstanding agent settlements" description="Money owed to SFG by Malé agents.">
          {data.lists.outstandingSettlements.length === 0 ? (
            <p className="text-xs text-muted-foreground">No outstanding settlements.</p>
          ) : (
            <ul className="max-h-64 space-y-2 overflow-y-auto sfg-scroll text-xs">
              {data.lists.outstandingSettlements.map((s) => (
                <li key={s.shipNo} className="flex items-center justify-between gap-2 rounded-lg border p-2">
                  <div>
                    <p className="font-medium">{s.agent}</p>
                    <p className="text-muted-foreground">{s.shipNo}{s.dueDate ? ` · due ${fmtDate(s.dueDate)}` : ''}</p>
                  </div>
                  <div className="text-right">
                    <Money cents={s.outstanding} />
                    {s.overdue ? <Badge variant="destructive" className="ml-1 text-[10px]">OVERDUE</Badge> : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
        <SectionCard title="Upcoming loan installments" description="Next 60 days, principal + interest.">
          {data.lists.upcomingLoanRepayments.length === 0 ? (
            <p className="text-xs text-muted-foreground">No installments due in the next 60 days.</p>
          ) : (
            <ul className="max-h-64 space-y-2 overflow-y-auto sfg-scroll text-xs">
              {data.lists.upcomingLoanRepayments.map((r, i) => (
                <li key={i} className="flex items-center justify-between gap-2 rounded-lg border p-2">
                  <div>
                    <p className="font-medium">{r.counterparty}</p>
                    <p className="text-muted-foreground">{r.loanNo} · due {fmtDate(r.dueDate)}</p>
                  </div>
                  <div className="text-right">
                    <Money cents={r.principal + r.interest} />
                    {r.overdue ? <Badge variant="destructive" className="ml-1 text-[10px]">OVERDUE</Badge> : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
        <SectionCard title="Recent transactions" description="Latest activity, drafts included.">
          <ul className="max-h-64 space-y-2 overflow-y-auto sfg-scroll text-xs">
            {data.lists.recentTransactions.map((t) => (
              <li key={t.id} className="flex items-center justify-between gap-2 rounded-lg border p-2">
                <div className="min-w-0">
                  <p className="truncate font-medium">{t.description}</p>
                  <p className="text-muted-foreground">{t.ref} · {fmtDate(t.date)}</p>
                </div>
                <div className="flex items-center gap-1.5">
                  <StatusBadge status={t.status} />
                  <Money cents={t.amountCents} />
                </div>
              </li>
            ))}
          </ul>
        </SectionCard>
      </div>

      {/* control centre */}
      <div id="control-centre">
        <SectionCard
          title="Financial Control Centre"
          description="Everything that needs attention, computed live. Click a group to jump to the relevant module."
        >
          <Tabs defaultValue="warnings">
            <TabsList>
              <TabsTrigger value="warnings">Warnings</TabsTrigger>
              <TabsTrigger value="calendar">Obligations calendar</TabsTrigger>
            </TabsList>
            <TabsContent value="warnings" className="pt-3">
              <div className="grid gap-3 md:grid-cols-2">
                {data.controlCentre.map((c) => (
                  <div key={c.key} className="rounded-lg border p-3">
                    <button className="mb-2 flex w-full items-center justify-between text-left" onClick={() => go(GROUP_LINKS[c.key] ?? 'dashboard')}>
                      <span className="text-sm font-medium">{c.label}</span>
                      <Badge variant={c.count > 0 ? 'destructive' : 'outline'} className="tabular">
                        {c.count}
                      </Badge>
                    </button>
                    {c.count === 0 ? (
                      <p className="text-xs text-muted-foreground">Nothing pending.</p>
                    ) : (
                      <ul className="max-h-40 space-y-1.5 overflow-y-auto sfg-scroll text-xs">
                        {c.items.slice(0, 8).map((i, idx) => (
                          <li key={idx} className="rounded border p-2">
                            <p className="font-medium">{i.label}</p>
                            <p className="text-muted-foreground">{i.detail}</p>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
              </div>
            </TabsContent>
            <TabsContent value="calendar" className="pt-3">
              <div id="calendar" className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-4">
                {(reminders?.calendar ?? []).map((day) => (
                  <div key={day.date} className={cn('rounded-lg border p-2', day.entries.length ? 'border-[color:var(--gold)]/40 bg-[color:var(--gold-soft)]/30' : '')}>
                    <p className="mb-1 text-xs font-semibold tabular">{fmtDate(day.date)}</p>
                    {day.entries.length === 0 ? (
                      <p className="text-[11px] text-muted-foreground">—</p>
                    ) : (
                      <ul className="space-y-1">
                        {day.entries.map((e, i) => (
                          <li key={i} className="text-[11px] leading-tight">
                            <span
                              className={cn(
                                'mr-1 inline-block h-1.5 w-1.5 rounded-full align-middle',
                                e.kind === 'loan' ? 'bg-destructive' : e.kind === 'ar' ? 'bg-[color:var(--gold)]' : 'bg-[color:var(--olive)]'
                              )}
                            />
                            {e.label}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
              </div>
            </TabsContent>
          </Tabs>
        </SectionCard>
      </div>
    </div>
  );
}
