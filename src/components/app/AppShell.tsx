'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTheme } from 'next-themes';
import { signOut } from 'next-auth/react';
import { toast } from 'sonner';
import { AnimatePresence, motion } from 'framer-motion';
import { api, useApi } from '@/lib/api-client';
import { MODULES, useNav } from '@/store/nav';
import { useAppCtx } from '@/store/app-ctx';
import { BrandMark } from '@/components/shared';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
  Anchor, ArrowLeftRight, BarChart3, Bell, BellRing, BookOpen, Boxes, CalendarDays,
  ChevronLeft, ChevronRight, FileSpreadsheet, FileText, FolderOpen, GitBranch,
  HardDrive, Landmark, LayoutDashboard, LogOut, Menu, Moon, PencilLine, Receipt,
  Search, Settings, Ship, ShoppingBag, Sparkles, Sun, Target, Users, Wallet,
} from 'lucide-react';
import { MODULE_VIEWS } from '@/components/modules';
import { DAILY_ENTRIES } from '@/components/modules/daily-entry';

// SFG — application shell: grouped collapsible sidebar, smooth Framer Motion
// page transitions, keyboard-navigable Quick Jump, live reminders, demo banner.

function initials(name: string): string {
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? '')
    .join('');
}

const ICONS: Record<string, typeof Anchor> = {
  dashboard: LayoutDashboard,
  'daily-entry': PencilLine,
  transactions: ArrowLeftRight,
  accounting: BookOpen,
  sales: ShoppingBag,
  expenses: Receipt,
  fishery: Ship,
  inventory: Boxes,
  shipments: Anchor,
  loans: Landmark,
  parties: Users,
  assets: HardDrive,
  divisions: GitBranch,
  bank: Wallet,
  invoices: FileText,
  documents: FolderOpen,
  statements: FileSpreadsheet,
  reports: BarChart3,
  budgets: Target,
  ai: Sparkles,
  settings: Settings,
};

const NAV_GROUPS = [
  { label: 'Workspace', keys: ['dashboard', 'daily-entry', 'transactions'] },
  { label: 'Fishery & Trade', keys: ['sales', 'expenses', 'fishery', 'inventory', 'shipments', 'parties'] },
  { label: 'Treasury & Assets', keys: ['loans', 'bank', 'assets', 'divisions', 'invoices', 'documents'] },
  { label: 'Books & Control', keys: ['accounting', 'statements', 'reports', 'budgets', 'ai', 'settings'] },
];

function iconFor(key: string) {
  return ICONS[key] ?? Anchor;
}

export function AppShell({ session }: { session: { name?: string | null; email?: string | null; role?: string | null } }) {
  const active = useNav((s) => s.active);
  const params = useNav((s) => s.params);
  const go = useNav((s) => s.go);
  const collapsed = useNav((s) => s.collapsed);
  const toggleCollapsed = useNav((s) => s.toggleCollapsed);
  const openDrawer = useNav((s) => s.setSidebar);
  const { theme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  const [jumpOpen, setJumpOpen] = useState(false);
  const [jumpQ, setJumpQ] = useState('');
  const [jumpIdx, setJumpIdx] = useState(0);

  useEffect(() => {
    setMounted(true);
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setJumpOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const { data: reminders, refresh: refreshReminders } = useApi<{
    items: { key: string; severity: string; title: string; detail: string; date: string | null; link: string }[];
    counts: { overdue: number; soon: number; info: number };
    calendar: { date: string; entries: { label: string; kind: string }[] }[];
  }>('/api/reminders');

  useEffect(() => {
    const hash = window.location.hash.replace('#', '');
    if (hash && (MODULES.some((m) => m.key === hash) || hash === 'recurring')) {
      useNav.setState({ active: hash });
    }
  }, []);

  const overdue = reminders?.counts.overdue ?? 0;
  const total = overdue + (reminders?.counts.soon ?? 0) + (reminders?.counts.info ?? 0);
  const sidebarActive = active === 'recurring' ? 'daily-entry' : active;
  const activeModule = MODULES.find((m) => m.key === sidebarActive);

  const ActiveView = useMemo(() => MODULE_VIEWS[active] ?? MODULE_VIEWS.dashboard, [active]);

  const jumpResults = useMemo(() => {
    const q = jumpQ.trim().toLowerCase();
    const items = [
      ...MODULES.map((m) => ({
        id: `mod-${m.key}`,
        group: 'Modules',
        label: `${String(m.n).padStart(2, '0')}. ${m.label}`,
        desc: m.desc,
        run: () => go(m.key),
      })),
      {
        id: 'mod-recurring',
        group: 'Modules',
        label: 'Recurring schedules',
        desc: 'Automated recurring expenses, income, and loan repayments',
        run: () => go('recurring'),
      },
      ...DAILY_ENTRIES.map((e) => ({
        id: `entry-${e.key}`,
        group: `Daily Entry · ${e.group}`,
        label: e.label,
        desc: e.hint,
        run: () => go('daily-entry', { entry: e.key }),
      })),
    ];
    if (!q) return items.slice(0, 12);
    return items.filter((i) => i.label.toLowerCase().includes(q) || i.desc.toLowerCase().includes(q) || i.group.toLowerCase().includes(q)).slice(0, 14);
  }, [jumpQ, go]);

  useEffect(() => {
    setJumpIdx(0);
  }, [jumpQ, jumpOpen]);

  return (
    <div className="min-h-screen bg-background">
      <div className="mx-auto flex min-h-screen w-full max-w-[1680px]">
        <aside
          className={cn(
            'sticky top-0 hidden h-screen shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground transition-[width] duration-200 ease-out lg:flex',
            collapsed ? 'w-[74px]' : 'w-[264px]'
          )}
        >
          <SidebarContent collapsed={collapsed} active={sidebarActive} go={go} sessionName={session.name ?? 'SFG'} sessionRole={session.role ?? null} layoutSuffix="desk" />
        </aside>

        <div className="flex min-h-screen min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-30 flex h-16 items-center gap-3 border-b border-border/80 bg-background/90 px-4 backdrop-blur-md lg:px-6">
            <Sheet onOpenChange={openDrawer}>
              <SheetTrigger asChild>
                <Button variant="outline" size="icon" className="lg:hidden" aria-label="Open navigation">
                  <Menu className="h-5 w-5" />
                </Button>
              </SheetTrigger>
              <SheetContent side="left" className="w-[280px] border-sidebar-border bg-sidebar p-0 text-sidebar-foreground">
                <SheetTitle className="sr-only">Navigation</SheetTitle>
                <SidebarContent collapsed={false} active={sidebarActive} go={go} sessionName={session.name ?? 'SFG'} sessionRole={session.role ?? null} layoutSuffix="mob" />
              </SheetContent>
            </Sheet>

            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <h1 className="truncate text-sm font-semibold tracking-tight sm:text-base">
                  {active === 'recurring'
                    ? '02. Daily Entry — Recurring schedules'
                    : activeModule
                      ? `${String(activeModule.n).padStart(2, '0')}. ${activeModule.label}`
                      : 'Dashboard'}
                </h1>
              </div>
              <p className="hidden truncate text-xs text-muted-foreground sm:block">
                {active === 'recurring' ? 'Scheduled expenses, income and loan repayments' : activeModule?.desc}
              </p>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                className="hidden h-9 gap-2 border-border/80 bg-card px-3 text-xs text-muted-foreground shadow-none hover:text-foreground sm:inline-flex"
                onClick={() => setJumpOpen(true)}
                aria-label="Quick jump (Ctrl+K)"
              >
                <Search className="h-3.5 w-3.5" />
                <span>Quick jump</span>
                <kbd className="rounded border border-border/80 bg-muted/60 px-1.5 py-0.5 font-mono text-[10px]">⌘K</kbd>
              </Button>
              <Button variant="outline" size="icon" className="sm:hidden" onClick={() => setJumpOpen(true)} aria-label="Quick jump">
                <Search className="h-4 w-4" />
              </Button>

              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    variant="outline"
                    size="icon"
                    className="relative border-border/80 bg-card shadow-none"
                    aria-label="Reminders"
                    onClick={() => void refreshReminders()}
                  >
                    {overdue > 0 ? <BellRing className="h-4 w-4 text-[color:var(--gold)]" /> : <Bell className="h-4 w-4" />}
                    {total > 0 ? (
                      <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-md bg-[color:var(--gold)] px-1 font-mono text-[10px] font-semibold text-black">
                        {total > 9 ? '9+' : total}
                      </span>
                    ) : null}
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="end" className="w-96 overflow-hidden p-0">
                  <div className="flex items-center justify-between border-b border-border/70 px-4 py-3">
                    <p className="text-sm font-semibold tracking-tight">Financial reminders</p>
                    <Badge variant="outline" className="rounded-md text-[11px] font-medium tabular">
                      {overdue} overdue · {reminders?.counts.soon ?? 0} soon
                    </Badge>
                  </div>
                  <ScrollArea className="max-h-96 sfg-scroll">
                    <div className="divide-y divide-border/60">
                      {(reminders?.items ?? []).length === 0 ? (
                        <p className="p-6 text-center text-xs text-muted-foreground">Nothing needs attention.</p>
                      ) : (
                        (reminders?.items ?? []).map((r) => (
                          <button
                            key={r.key}
                            className="block w-full px-4 py-3 text-left transition hover:bg-muted/60"
                            onClick={() => {
                              if (r.link === 'recurring') return go('recurring');
                              if (r.link && MODULES.some((m) => m.key === r.link)) return go(r.link);
                              return go('dashboard', { scrollTo: 'control-centre' });
                            }}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <p className="truncate text-xs font-medium">{r.title}</p>
                              <span
                                className={cn(
                                  'shrink-0 text-[10px] font-medium uppercase tracking-wide',
                                  r.severity === 'overdue'
                                    ? 'text-destructive'
                                    : r.severity === 'soon'
                                      ? 'text-[color:var(--gold)]'
                                      : 'text-muted-foreground'
                                )}
                              >
                                {r.severity}
                              </span>
                            </div>
                            <p className="mt-0.5 text-xs text-muted-foreground">{r.detail}</p>
                          </button>
                        ))
                      )}
                    </div>
                  </ScrollArea>
                  <div className="border-t border-border/70 p-2">
                    <Button variant="ghost" size="sm" className="w-full" onClick={() => go('dashboard', { scrollTo: 'calendar' })}>
                      <CalendarDays className="mr-2 h-4 w-4" /> Open obligations calendar
                    </Button>
                  </div>
                </PopoverContent>
              </Popover>

              <Button
                variant="outline"
                size="icon"
                className="border-border/80 bg-card shadow-none"
                aria-label="Toggle theme"
                onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
              >
                {mounted && theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              </Button>
              <Button
                variant="outline"
                size="icon"
                className="hidden border-border/80 bg-card shadow-none lg:inline-flex"
                aria-label="Collapse navigation"
                onClick={toggleCollapsed}
              >
                {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
              </Button>
            </div>
          </header>

          <DemoBanner />

          <main className="flex-1 p-4 sm:p-5 lg:p-6">
            <div className="mx-auto w-full max-w-[1400px]">
              <AnimatePresence mode="wait">
                <motion.div
                  key={active}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                >
                  <ActiveView params={params} />
                </motion.div>
              </AnimatePresence>
            </div>
          </main>

          <footer className="mt-auto border-t border-border/60 px-4 py-3 text-[11px] text-muted-foreground lg:px-6">
            <div className="mx-auto flex w-full max-w-[1400px] flex-wrap items-center justify-between gap-2">
              <span>Saimaa Family Group · Velidhoo, Noonu Atoll, Maldives</span>
              <span>Derived live from the double-entry ledger</span>
            </div>
          </footer>
        </div>
      </div>

      <Dialog open={jumpOpen} onOpenChange={(o) => { setJumpOpen(o); if (!o) setJumpQ(''); }}>
        <DialogContent className="max-w-lg overflow-hidden p-0">
          <DialogHeader className="sr-only">
            <DialogTitle>Quick jump</DialogTitle>
          </DialogHeader>
          <div className="border-b border-border/70 p-3">
            <Input
              autoFocus
              value={jumpQ}
              onChange={(e) => setJumpQ(e.target.value)}
              placeholder="Jump to module or daily entry (↑/↓ to select, Enter to open)…"
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setJumpIdx((i) => (jumpResults.length ? (i + 1) % jumpResults.length : 0));
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setJumpIdx((i) => (jumpResults.length ? (i - 1 + jumpResults.length) % jumpResults.length : 0));
                } else if (e.key === 'Enter' && jumpResults[jumpIdx]) {
                  e.preventDefault();
                  jumpResults[jumpIdx].run();
                  setJumpOpen(false);
                  setJumpQ('');
                }
              }}
            />
          </div>
          <div className="max-h-80 divide-y divide-border/60 overflow-y-auto sfg-scroll">
            {jumpResults.length === 0 ? (
              <p className="p-6 text-center text-xs text-muted-foreground">No matching modules or entry forms.</p>
            ) : (
              jumpResults.map((item, idx) => (
                <button
                  key={item.id}
                  onMouseEnter={() => setJumpIdx(idx)}
                  className={cn(
                    'flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors',
                    idx === jumpIdx ? 'bg-accent text-accent-foreground' : 'hover:bg-muted/60'
                  )}
                  onClick={() => {
                    item.run();
                    setJumpOpen(false);
                    setJumpQ('');
                  }}
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{item.label}</p>
                    <p className="truncate text-xs text-muted-foreground">{item.desc}</p>
                  </div>
                  <span className="shrink-0 text-[11px] text-muted-foreground">{item.group}</span>
                </button>
              ))
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function SidebarContent({
  collapsed,
  active,
  go,
  sessionName,
  sessionRole,
  layoutSuffix,
}: {
  collapsed: boolean;
  active: string;
  go: (k: string) => void;
  sessionName: string;
  sessionRole: string | null;
  layoutSuffix: string;
}) {
  const { theme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    setMounted(true);
  }, []);
  const settings = useAppCtx((s) => s.ctx?.settings);
  const company = settings?.tradingName || settings?.companyName || 'SFG Finance';

  return (
    <div className="flex h-full flex-col">
      <div className={cn('flex h-16 items-center gap-3 border-b border-sidebar-border px-4', collapsed && 'justify-center px-2')}>
        <BrandMark size="sm" />
        {!collapsed ? (
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold tracking-tight text-sidebar-foreground">{company}</p>
            <p className="truncate text-[11px] text-sidebar-foreground/55">Finance &amp; Operations</p>
          </div>
        ) : null}
      </div>

      <nav className="flex-1 space-y-3 overflow-y-auto sfg-scroll py-3" aria-label="Main navigation">
        {NAV_GROUPS.map((group) => {
          const items = group.keys
            .map((k) => MODULES.find((m) => m.key === k))
            .filter((m): m is NonNullable<typeof m> => Boolean(m));
          return (
            <div key={group.label}>
              {!collapsed ? (
                <p className="px-4 pb-1 text-[11px] font-medium text-sidebar-foreground/45">{group.label}</p>
              ) : (
                <div className="mx-3 my-1.5 border-t border-sidebar-border/60 first:hidden" />
              )}
              <div className="space-y-0.5 px-2">
                {items.map((m) => {
                  const isActive = m.key === active;
                  const Icon = iconFor(m.key);
                  return (
                    <button
                      key={m.key}
                      onClick={() => go(m.key)}
                      title={collapsed ? `${m.n}. ${m.label}` : undefined}
                      className={cn(
                        'relative flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors duration-150',
                        isActive
                          ? 'font-semibold text-[color:var(--gold)]'
                          : 'text-sidebar-foreground/78 hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground',
                        collapsed && 'justify-center px-2'
                      )}
                    >
                      {isActive ? (
                        <motion.span
                          layoutId={`sfg-nav-active-${layoutSuffix}`}
                          transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                          className="absolute inset-0 rounded-lg bg-[color:var(--gold)]/15"
                        />
                      ) : null}
                      <Icon className={cn('relative z-10 h-4 w-4 shrink-0', isActive ? 'text-[color:var(--gold)]' : 'text-sidebar-foreground/60')} />
                      {!collapsed ? <span className="relative z-10 min-w-0 flex-1 truncate">{m.label}</span> : null}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </nav>

      <div className="border-t border-sidebar-border p-3">
        <div className={cn('flex items-center gap-2.5', collapsed && 'justify-center')}>
          <div className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-sidebar-accent text-xs font-semibold text-sidebar-accent-foreground', collapsed && 'hidden')}>
            {initials(sessionName)}
          </div>
          {!collapsed ? (
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-medium text-sidebar-foreground">{sessionName}</p>
              <p className="truncate text-[11px] text-sidebar-foreground/55">{sessionRole ?? 'Administrator'}</p>
            </div>
          ) : null}
        </div>
        <div className={cn('mt-3 flex items-center', collapsed ? 'justify-center' : 'justify-between')}>
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-foreground"
            aria-label="Toggle theme"
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          >
            {mounted && theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </Button>
          {!collapsed ? (
            <button
              className="flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-sidebar-foreground/70 transition hover:bg-sidebar-accent hover:text-sidebar-foreground"
              onClick={() => {
                void signOut({ redirect: false }).then(() => window.location.reload());
              }}
            >
              <LogOut className="h-3.5 w-3.5" /> Sign out
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function DemoBanner() {
  const { data, refresh } = useApi<{ needed: boolean; demoLoaded: boolean }>('/api/setup');
  const loadCtx = useAppCtx((s) => s.load);
  if (!data?.demoLoaded) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[color:var(--gold)]/30 bg-[color:var(--gold-soft)]/45 px-4 py-2 text-xs lg:px-6">
      <p className="text-foreground/90">
        <span className="font-semibold">Demo dataset active.</span> Sample rows are isolated from real entries and can be purged anytime in{' '}
        <button className="font-medium underline underline-offset-2" onClick={() => useNav.getState().go('settings')}>
          Settings → Demo data
        </button>
        .
      </p>
      <Button
        size="sm"
        variant="outline"
        className="h-7 whitespace-nowrap text-xs"
        onClick={async () => {
          try {
            const res = await api.post<{ deleted: number }>('/api/purge', { confirm: 'PURGE' });
            toast.success(`Demo data purged (${res.deleted} rows removed). Ready for real records.`);
            void refresh();
            void loadCtx();
            useNav.getState().go('dashboard');
          } catch (e) {
            toast.error(e instanceof Error ? e.message : 'Purge failed.');
          }
        }}
      >
        Purge demo data
      </Button>
    </div>
  );
}
