'use client';

import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { useApi } from '@/lib/api-client';
import { useNav } from '@/store/nav';
import {
  ChartTooltip, EmptyState, ModuleSkeleton, Money, SectionCard, SegmentedControl, StatCard, StatusBadge,
} from '@/components/shared';
import { fmtDate, monthName } from '@/lib/dates';
import { fmtMVR } from '@/lib/money';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { ChevronRight, CircleDollarSign, FileSpreadsheet, Plus, Receipt, TrendingUp, Wallet } from 'lucide-react';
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

const GOLD = 'var(--chart-1)';
const OLIVE = 'var(--chart-2)';
const NAVY = 'var(--chart-3)';
const SKY = 'var(--chart-4)';
const RED = 'var(--chart-5)';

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

const formatAxisMvr = (cents: number) => {
  if (cents === 0) return '0';
  const mvr = cents / 100;
  if (Math.abs(mvr) >= 1000000) return `${(mvr / 1000000).toFixed(1)}M`;
  if (Math.abs(mvr) >= 1000) return `${(mvr / 1000).toFixed(0)}k`;
  return mvr.toFixed(0);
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

  if (loading && !data) return <ModuleSkeleton kpis={4} />;
  if (error) return <EmptyState title="Could not load the dashboard" hint={error} />;
  if (!data) return null;

  const k = data.kpis;
  const months = data.charts.monthly.map((m) => ({ ...m, label: monthName(m.month) }));
  const cashMonths = data.charts.cashMonthly.map((m) => ({ ...m, label: monthName(m.month) }));
  const divisionSlices = data.charts.revenueByDivision.filter((d) => d.value > 0);
  const empty = k.revenue === 0 && k.expenses === 0 && k.cash === 0 && k.inventoryValue === 0;
  const grossPct = k.revenue > 0 ? (k.grossProfit / k.revenue) * 100 : null;
  const netPct = k.revenue > 0 ? (k.netProfit / k.revenue) * 100 : null;
  const equityRatio = k.totalAssets > 0 ? (k.equity / k.totalAssets) * 100 : null;
  const totalLiquidity = (k.cash ?? 0) + (k.bankTotal ?? 0);

  return (
    <div className="space-y-6">
      {/* Corporate Executive Masthead */}
      <div className="flex flex-col gap-3 rounded-xl border border-border/80 bg-card px-5 py-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)] dark:shadow-[0_1px_3px_rgba(0,0,0,0.35)] lg:flex-row lg:items-center lg:justify-between">
        <div>
          <p className="text-sm font-semibold tracking-tight">Consolidated Financial Position</p>
          <p className="mt-0.5 text-xs text-muted-foreground tabular">
            {data.period.label} · {fmtDate(data.period.from)} — {fmtDate(data.period.to)} · Reporting currency: MVR
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <SegmentedControl value={activePreset} onChange={setActivePreset} options={PRESETS} />
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" className="gap-1.5 whitespace-nowrap" onClick={() => go('statements')}>
              <FileSpreadsheet className="h-3.5 w-3.5" /> Statements
            </Button>
            <Button size="sm" className="gap-1.5 whitespace-nowrap" onClick={() => go('daily-entry')}>
              <Plus className="h-3.5 w-3.5" /> Record entry
            </Button>
          </div>
        </div>
      </div>

      {empty ? (
        <EmptyState
          title="No financial records yet"
          hint="Record your first entry in Daily Entry, or load the demo dataset from Settings to explore the system with sample data."
          action={
            <Button size="sm" variant="outline" onClick={() => go('daily-entry')}>
              Open Daily Entry
            </Button>
          }
        />
      ) : null}

      {/* Primary Executive Pulse */}
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
        className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"
      >
        <StatCard
          featured
          label="Revenue"
          icon={<TrendingUp className="h-3.5 w-3.5" />}
          cents={k.revenue}
          tone="gold"
          progress={{ ratio: grossPct !== null ? grossPct / 100 : 0, tone: 'gold' }}
          hint={grossPct !== null ? `Gross margin ${grossPct.toFixed(1)}%` : data.period.label}
          onClick={() => go('sales')}
        />
        <StatCard
          featured
          label="Net profit"
          icon={<CircleDollarSign className="h-3.5 w-3.5" />}
          cents={k.netProfit}
          tone={k.netProfit >= 0 ? 'olive' : 'danger'}
          progress={{ ratio: netPct !== null ? Math.abs(netPct) / 100 : 0, tone: k.netProfit >= 0 ? 'olive' : 'danger' }}
          hint={netPct !== null ? `Net margin ${netPct.toFixed(1)}%` : 'Revenue less COGS and expenses'}
          onClick={() => go('statements')}
        />
        <StatCard
          featured
          label="Cash & bank liquidity"
          icon={<Wallet className="h-3.5 w-3.5" />}
          cents={totalLiquidity}
          progress={{ ratio: totalLiquidity > 0 ? k.bankTotal / totalLiquidity : 0, tone: 'navy' }}
          hint={`Cash ${fmtMVR(k.cash)} · Bank ${fmtMVR(k.bankTotal)}`}
          onClick={() => go('bank')}
        />
        <StatCard
          featured
          label="Expenses & COGS"
          icon={<Receipt className="h-3.5 w-3.5" />}
          cents={k.expenses}
          progress={{ ratio: k.revenue > 0 ? Math.min(1, k.expenses / k.revenue) : 0, tone: 'danger' }}
          hint={`Gross profit ${fmtMVR(k.grossProfit)}`}
          onClick={() => go('expenses')}
        />
      </motion.div>

      {/* Precision Financial Ratio Strip (derived live from ledger KPIs) */}
      {!empty ? (
        <div className="grid gap-3 rounded-xl border border-border/80 bg-card p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)] sm:grid-cols-3 dark:shadow-[0_1px_3px_rgba(0,0,0,0.35)]">
          {[
            {
              label: 'Gross margin',
              value: grossPct,
              detail: `${fmtMVR(k.grossProfit)} on ${fmtMVR(k.revenue)} sales`,
              barColor: 'bg-[color:var(--gold)]',
            },
            {
              label: 'Net profit margin',
              value: netPct,
              detail: `${fmtMVR(k.netProfit)} net after all expenses`,
              barColor: (netPct ?? 0) >= 0 ? 'bg-[color:var(--olive)]' : 'bg-destructive',
            },
            {
              label: 'Equity capitalization',
              value: equityRatio,
              detail: `${fmtMVR(k.equity)} equity / ${fmtMVR(k.totalAssets)} assets`,
              barColor: 'bg-primary',
            },
          ].map((ratio) => (
            <div key={ratio.label} className="space-y-1.5 sm:px-2 sm:first:pl-0 sm:last:pr-0">
              <div className="flex items-baseline justify-between gap-2 text-xs">
                <span className="font-medium text-muted-foreground">{ratio.label}</span>
                <span className="font-semibold tabular">{ratio.value !== null ? `${ratio.value.toFixed(1)}%` : '—'}</span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                <motion.div
                  initial={{ scaleX: 0 }}
                  animate={{ scaleX: ratio.value !== null ? Math.max(0, Math.min(1, Math.abs(ratio.value) / 100)) : 0 }}
                  transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
                  style={{ originX: 0 }}
                  className={cn('h-full w-full rounded-full', ratio.barColor)}
                />
              </div>
              <p className="truncate text-[11px] text-muted-foreground tabular">{ratio.detail}</p>
            </div>
          ))}
        </div>
      ) : null}

      {/* Working Capital & Balance Sheet Strip */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
        <StatCard label="Receivables" cents={k.accountsReceivable} onClick={() => go('parties')} />
        <StatCard label="Payables" cents={k.accountsPayable} onClick={() => go('parties')} />
        <StatCard
          label="Loans payable"
          cents={k.loansPayable}
          hint={`Owed to SFG ${fmtMVR(k.loansReceivable)}`}
          onClick={() => go('loans')}
        />
        <StatCard
          label="Inventory value"
          cents={k.inventoryValue}
          hint={`With agents ${fmtMVR(k.consignmentValue)}`}
          onClick={() => go('inventory')}
        />
        <StatCard label="Total assets" cents={k.totalAssets} onClick={() => go('statements')} />
        <StatCard label="Total liabilities" cents={k.totalLiabilities} onClick={() => go('statements')} />
        <StatCard label="Total equity" cents={k.equity} tone="navy" onClick={() => go('statements')} />
      </div>

      {/* Charts */}
      <div className="grid gap-4 xl:grid-cols-2">
        <SectionCard title="Monthly revenue & expenses" description="Posted revenue against expenses including cost of fish sold.">
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={months} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <defs>
                  <linearGradient id="sfgRevGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor={GOLD} stopOpacity={0.38} />
                    <stop offset="95%" stopColor={GOLD} stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border)" strokeOpacity={0.7} />
                <XAxis dataKey="label" fontSize={11} tickLine={false} axisLine={false} stroke="var(--muted-foreground)" />
                <YAxis fontSize={11} tickFormatter={formatAxisMvr} tickLine={false} axisLine={false} width={44} stroke="var(--muted-foreground)" />
                <RTooltip content={<ChartTooltip />} />
                <Legend wrapperStyle={{ fontSize: 11, paddingTop: 8 }} />
                <Area type="monotone" dataKey="revenue" name="Revenue" stroke={GOLD} fill="url(#sfgRevGrad)" strokeWidth={2.2} animationDuration={450} />
                <Line type="monotone" dataKey="expenses" name="Expenses" stroke={RED} strokeWidth={2} dot={false} animationDuration={450} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </SectionCard>

        <SectionCard title="Profit trend" description="Net profit progression by month.">
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={months} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border)" strokeOpacity={0.7} />
                <XAxis dataKey="label" fontSize={11} tickLine={false} axisLine={false} stroke="var(--muted-foreground)" />
                <YAxis fontSize={11} tickFormatter={formatAxisMvr} tickLine={false} axisLine={false} width={44} stroke="var(--muted-foreground)" />
                <RTooltip content={<ChartTooltip />} />
                <Legend wrapperStyle={{ fontSize: 11, paddingTop: 8 }} />
                <Line type="monotone" dataKey="profit" name="Net profit" stroke={OLIVE} strokeWidth={2.25} dot={{ r: 2.5 }} activeDot={{ r: 4 }} animationDuration={450} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </SectionCard>

        <SectionCard title="Cash flow" description="Net cash movement across all cash and bank accounts.">
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={cashMonths} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border)" strokeOpacity={0.7} />
                <XAxis dataKey="label" fontSize={11} tickLine={false} axisLine={false} stroke="var(--muted-foreground)" />
                <YAxis fontSize={11} tickFormatter={formatAxisMvr} tickLine={false} axisLine={false} width={44} stroke="var(--muted-foreground)" />
                <RTooltip content={<ChartTooltip />} />
                <Bar dataKey="net" name="Net cash" radius={[5, 5, 0, 0]} maxBarSize={38} animationDuration={450}>
                  {cashMonths.map((m, i) => (
                    <Cell key={i} fill={m.net >= 0 ? OLIVE : RED} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </SectionCard>

        <SectionCard title="Revenue by division" description="Consolidated contribution per business division.">
          <div className="h-64">
            {divisionSlices.length === 0 ? (
              <div className="flex h-full items-center justify-center text-xs text-muted-foreground">No division revenue in this period.</div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={divisionSlices}
                    dataKey="value"
                    nameKey="name"
                    innerRadius={58}
                    outerRadius={88}
                    paddingAngle={3}
                    stroke="var(--card)"
                    strokeWidth={2}
                    animationDuration={450}
                  >
                    {divisionSlices.map((_, i) => (
                      <Cell key={i} fill={[GOLD, OLIVE, NAVY, SKY, RED][i % 5]} />
                    ))}
                  </Pie>
                  <RTooltip content={<ChartTooltip />} />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                </PieChart>
              </ResponsiveContainer>
            )}
          </div>
        </SectionCard>

        <SectionCard title="Expense breakdown" description="Largest cost categories in the selected period.">
          <div className="h-64">
            {data.charts.expenseBreakdown.length === 0 ? (
              <div className="flex h-full items-center justify-center text-xs text-muted-foreground">No expenses posted in this period.</div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.charts.expenseBreakdown} layout="vertical" margin={{ top: 4, right: 16, left: 12, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="var(--border)" strokeOpacity={0.7} />
                  <XAxis type="number" fontSize={11} tickFormatter={formatAxisMvr} tickLine={false} axisLine={false} stroke="var(--muted-foreground)" />
                  <YAxis type="category" dataKey="name" fontSize={11} width={132} tickLine={false} axisLine={false} stroke="var(--muted-foreground)" />
                  <RTooltip content={<ChartTooltip />} />
                  <Bar dataKey="value" name="Amount" fill={NAVY} radius={[0, 5, 5, 0]} maxBarSize={22} animationDuration={450} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </SectionCard>

        <SectionCard title="Sales performance by species" description="Revenue generated by each fish species.">
          <div className="h-64">
            {data.charts.salesPerformance.bySpecies.length === 0 ? (
              <div className="flex h-full items-center justify-center text-xs text-muted-foreground">No species sales in this period.</div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.charts.salesPerformance.bySpecies} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border)" strokeOpacity={0.7} />
                  <XAxis dataKey="name" fontSize={11} tickLine={false} axisLine={false} stroke="var(--muted-foreground)" />
                  <YAxis fontSize={11} tickFormatter={formatAxisMvr} tickLine={false} axisLine={false} width={44} stroke="var(--muted-foreground)" />
                  <RTooltip
                    content={
                      <ChartTooltip
                        valueFormatter={(v, name) => (name === 'Revenue' ? fmtMVR(v) : `${(v / 1000).toFixed(0)} kg`)}
                      />
                    }
                  />
                  <Bar dataKey="revenue" name="Revenue" fill={GOLD} radius={[5, 5, 0, 0]} maxBarSize={42} animationDuration={450} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </SectionCard>
      </div>

      {/* Operational Lists */}
      <div className="grid gap-4 xl:grid-cols-3">
        <SectionCard
          title="Outstanding agent settlements"
          description="Consignment balances owed by Malé agents."
          contentClassName="p-0"
        >
          {data.lists.outstandingSettlements.length === 0 ? (
            <p className="p-5 text-xs text-muted-foreground">No outstanding settlements.</p>
          ) : (
            <ul className="max-h-72 divide-y divide-border/60 overflow-y-auto sfg-scroll text-xs">
              {data.lists.outstandingSettlements.map((s) => (
                <li key={s.shipNo}>
                  <button
                    className="flex w-full items-center justify-between gap-3 px-5 py-3 text-left transition hover:bg-muted/50"
                    onClick={() => go('shipments')}
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium">{s.agent}</p>
                      <p className="mt-0.5 text-muted-foreground tabular">
                        {s.shipNo}
                        {s.dueDate ? ` · due ${fmtDate(s.dueDate)}` : ''}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2 text-right">
                      <div>
                        <Money cents={s.outstanding} className="font-medium" />
                        {s.overdue ? <p className="text-[10px] font-medium text-destructive">Overdue</p> : null}
                      </div>
                      <ChevronRight className="h-3.5 w-3.5 text-muted-foreground/60" />
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>

        <SectionCard
          title="Upcoming loan installments"
          description="Principal and interest due within 60 days."
          contentClassName="p-0"
        >
          {data.lists.upcomingLoanRepayments.length === 0 ? (
            <p className="p-5 text-xs text-muted-foreground">No installments due in the next 60 days.</p>
          ) : (
            <ul className="max-h-72 divide-y divide-border/60 overflow-y-auto sfg-scroll text-xs">
              {data.lists.upcomingLoanRepayments.map((r, i) => (
                <li key={i}>
                  <button
                    className="flex w-full items-center justify-between gap-3 px-5 py-3 text-left transition hover:bg-muted/50"
                    onClick={() => go('loans')}
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium">{r.counterparty}</p>
                      <p className="mt-0.5 text-muted-foreground tabular">
                        {r.loanNo} · due {fmtDate(r.dueDate)}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2 text-right">
                      <div>
                        <Money cents={r.principal + r.interest} className="font-medium" />
                        {r.overdue ? <p className="text-[10px] font-medium text-destructive">Overdue</p> : null}
                      </div>
                      <ChevronRight className="h-3.5 w-3.5 text-muted-foreground/60" />
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>

        <SectionCard
          title="Recent transactions"
          description="Latest posted and draft ledger entries."
          contentClassName="p-0"
        >
          {data.lists.recentTransactions.length === 0 ? (
            <p className="p-5 text-xs text-muted-foreground">No transactions recorded yet.</p>
          ) : (
            <ul className="max-h-72 divide-y divide-border/60 overflow-y-auto sfg-scroll text-xs">
              {data.lists.recentTransactions.map((t) => (
                <li key={t.id}>
                  <button
                    className="flex w-full items-center justify-between gap-3 px-5 py-3 text-left transition hover:bg-muted/50"
                    onClick={() => go('transactions', { openId: t.id })}
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium">{t.description}</p>
                      <p className="mt-0.5 text-muted-foreground tabular">
                        {t.ref} · {fmtDate(t.date)}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <StatusBadge status={t.status} />
                      <Money cents={t.amountCents} className="font-medium" />
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
      </div>

      {/* Financial Control Centre */}
      <div id="control-centre">
        <SectionCard
          title="Financial Control Centre"
          description="Live operational exceptions and upcoming obligations across the ledger."
        >
          <Tabs defaultValue="warnings">
            <TabsList>
              <TabsTrigger value="warnings">Exceptions &amp; controls</TabsTrigger>
              <TabsTrigger value="calendar">Obligations calendar</TabsTrigger>
            </TabsList>
            <TabsContent value="warnings" className="pt-4">
              <div className="grid gap-4 md:grid-cols-2">
                {data.controlCentre.map((c) => (
                  <div key={c.key} className="overflow-hidden rounded-xl border border-border/80 bg-muted/15">
                    <button
                      className="flex w-full items-center justify-between border-b border-border/60 px-4 py-3 text-left transition hover:bg-muted/40"
                      onClick={() => go(GROUP_LINKS[c.key] ?? 'dashboard')}
                    >
                      <span className="text-sm font-semibold tracking-tight">{c.label}</span>
                      <span
                        className={cn(
                          'rounded-md border px-2 py-0.5 text-xs font-semibold tabular',
                          c.count > 0
                            ? 'border-destructive/40 bg-destructive/10 text-destructive'
                            : 'border-border/70 bg-background text-muted-foreground'
                        )}
                      >
                        {c.count}
                      </span>
                    </button>
                    {c.count === 0 ? (
                      <p className="px-4 py-3 text-xs text-muted-foreground">Nothing pending.</p>
                    ) : (
                      <ul className="max-h-48 divide-y divide-border/50 overflow-y-auto sfg-scroll text-xs">
                        {c.items.slice(0, 8).map((i, idx) => (
                          <li key={idx}>
                            <button
                              className="flex w-full items-center justify-between gap-2 px-4 py-2.5 text-left transition hover:bg-muted/50"
                              onClick={() => go(i.link || GROUP_LINKS[c.key] || 'dashboard')}
                            >
                              <div className="min-w-0">
                                <p className="truncate font-medium">{i.label}</p>
                                <p className="truncate text-muted-foreground">{i.detail}</p>
                              </div>
                              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground/60" />
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
              </div>
            </TabsContent>
            <TabsContent value="calendar" className="pt-4">
              <div id="calendar" className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                {(reminders?.calendar ?? []).map((day) => (
                  <div
                    key={day.date}
                    className={cn(
                      'rounded-lg border p-3',
                      day.entries.length ? 'border-[color:var(--gold)]/40 bg-[color:var(--gold-soft)]/25' : 'border-border/70 bg-muted/15'
                    )}
                  >
                    <p className="mb-1.5 text-xs font-semibold tabular">{fmtDate(day.date)}</p>
                    {day.entries.length === 0 ? (
                      <p className="text-[11px] text-muted-foreground">—</p>
                    ) : (
                      <ul className="space-y-1">
                        {day.entries.map((e, i) => (
                          <li key={i} className="flex items-start justify-between gap-2 text-[11px] leading-snug">
                            <span>{e.label}</span>
                            <span
                              className={cn(
                                'shrink-0 font-medium uppercase',
                                e.kind === 'loan' ? 'text-destructive' : e.kind === 'ar' ? 'text-[color:var(--gold)]' : 'text-[color:var(--olive)]'
                              )}
                            >
                              {e.kind}
                            </span>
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
