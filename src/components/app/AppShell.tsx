'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTheme } from 'next-themes';
import { signOut } from 'next-auth/react';
import { toast } from 'sonner';
import { api, useApi } from '@/lib/api-client';
import { MODULES, useNav } from '@/store/nav';
import { useAppCtx } from '@/store/app-ctx';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Anchor, Bell, BellRing, CalendarDays, ChevronLeft, ChevronRight, LayoutDashboard, LogIn, Menu, Moon, PencilLine, Sun,
} from 'lucide-react';
import { MODULE_VIEWS } from '@/components/modules';

// SFG — application shell: collapsible sidebar (21 modules), topbar with
// in-app reminders, demo banner, sticky footer.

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
};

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
  useEffect(() => {
    setMounted(true);
  }, []);

  const { data: reminders, refresh: refreshReminders } = useApi<{
    items: { key: string; severity: string; title: string; detail: string; date: string | null; link: string }[];
    counts: { overdue: number; soon: number; info: number };
    calendar: { date: string; entries: { label: string; kind: string }[] }[];
  }>('/api/reminders');

  useEffect(() => {
    const hash = window.location.hash.replace('#', '');
    if (hash && MODULES.some((m) => m.key === hash)) {
      useNav.setState({ active: hash });
    }
  }, []);

  const overdue = reminders?.counts.overdue ?? 0;
  const total = overdue + (reminders?.counts.soon ?? 0) + (reminders?.counts.info ?? 0);
  const activeModule = MODULES.find((m) => m.key === active);

  const ActiveView = useMemo(() => MODULE_VIEWS[active] ?? MODULE_VIEWS.dashboard, [active]);

  return (
    <div className="min-h-screen bg-background">
      <div className="mx-auto flex min-h-screen w-full max-w-[1600px]">
        <aside
          className={cn(
            'sticky top-0 hidden h-screen shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground transition-[width] duration-200 lg:flex',
            collapsed ? 'w-[76px]' : 'w-[268px]'
          )}
        >
          <SidebarContent collapsed={collapsed} active={active} go={go} sessionName={session.name ?? 'SFG'} sessionRole={session.role ?? null} />
        </aside>

        <div className="flex min-h-screen min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-30 flex items-center gap-2 border-b bg-background/95 p-3 backdrop-blur sm:gap-3 sm:p-4">
            <Sheet onOpenChange={openDrawer}>
              <SheetTrigger asChild>
                <Button variant="outline" size="icon" className="lg:hidden" aria-label="Open navigation">
                  <Menu className="h-5 w-5" />
                </Button>
              </SheetTrigger>
              <SheetContent side="left" className="w-[280px] bg-sidebar p-0 text-sidebar-foreground">
                <SheetTitle className="sr-only">Navigation</SheetTitle>
                <SidebarContent collapsed={false} active={active} go={go} sessionName={session.name ?? 'SFG'} sessionRole={session.role ?? null} />
              </SheetContent>
            </Sheet>

            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold sm:text-base">
                {activeModule ? `${activeModule.n}. ${activeModule.label}` : 'Dashboard'}
              </p>
              <p className="hidden truncate text-xs text-muted-foreground sm:block">{activeModule?.desc}</p>
            </div>

            <Popover>
              <PopoverTrigger asChild>
                <Button variant="outline" size="icon" className="relative" aria-label="Reminders" onClick={() => void refreshReminders()}>
                  {overdue > 0 ? <BellRing className="h-5 w-5 text-[color:var(--gold)]" /> : <Bell className="h-5 w-5" />}
                  {total > 0 ? (
                    <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-[color:var(--gold)] px-1 text-[10px] font-bold text-black">
                      {total > 9 ? '9+' : total}
                    </span>
                  ) : null}
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-96 p-0">
                <div className="flex items-center justify-between border-b p-3">
                  <p className="text-sm font-semibold">Financial reminders</p>
                  <Badge variant="outline" className="text-[10px]">
                    {overdue} overdue · {reminders?.counts.soon ?? 0} soon
                  </Badge>
                </div>
                <ScrollArea className="max-h-96 sfg-scroll">
                  <div className="divide-y">
                    {(reminders?.items ?? []).length === 0 ? (
                      <p className="p-6 text-center text-xs text-muted-foreground">Nothing needs attention.</p>
                    ) : (
                      (reminders?.items ?? []).map((r) => (
                        <button
                          key={r.key}
                          className="block w-full p-3 text-left transition hover:bg-accent"
                          onClick={() => go(r.link && MODULES.some((m) => m.key === r.link) ? r.link : 'dashboard', { scrollTo: 'control-centre' })}
                        >
                          <p className="flex items-center gap-2 text-xs font-medium">
                            <span
                              className={cn(
                                'inline-block h-2 w-2 rounded-full',
                                r.severity === 'overdue' ? 'bg-destructive' : r.severity === 'soon' ? 'bg-[color:var(--gold)]' : 'bg-muted-foreground'
                              )}
                            />
                            {r.title}
                          </p>
                          <p className="mt-0.5 pl-4 text-xs text-muted-foreground">{r.detail}</p>
                        </button>
                      ))
                    )}
                  </div>
                </ScrollArea>
                <div className="border-t p-2">
                  <Button variant="ghost" size="sm" className="w-full" onClick={() => go('dashboard', { scrollTo: 'calendar' })}>
                    <CalendarDays className="mr-2 h-4 w-4" /> Open obligations calendar
                  </Button>
                </div>
              </PopoverContent>
            </Popover>

            <Button variant="outline" size="icon" aria-label="Toggle theme" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
              {mounted && theme === 'dark' ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
            </Button>
            <Button variant="outline" size="icon" className="hidden lg:inline-flex" aria-label="Collapse navigation" onClick={toggleCollapsed}>
              {collapsed ? <ChevronRight className="h-5 w-5" /> : <ChevronLeft className="h-5 w-5" />}
            </Button>
          </header>

          <DemoBanner />

          <main className="flex-1 p-3 sm:p-4 lg:p-6">
            <ActiveView params={params} />
          </main>

          <footer className="mt-auto border-t px-4 py-3 text-[11px] text-muted-foreground">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>SFG Finance &amp; Operations · Saimaa Family Group — Velidhoo, Noonu Atoll, Maldives</span>
              <span>Every figure on this screen is derived live from the double-entry ledger.</span>
            </div>
          </footer>
        </div>
      </div>
    </div>
  );
}

function SidebarContent({ collapsed, active, go, sessionName, sessionRole }: { collapsed: boolean; active: string; go: (k: string) => void; sessionName: string; sessionRole: string | null }) {
  const { theme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    setMounted(true);
  }, []);
  const settings = useAppCtx((s) => s.ctx?.settings);
  const company = settings?.companyName ?? 'Saimaa Family Group';
  return (
    <div className="flex h-full flex-col">
      <div className={cn('flex items-center gap-3 border-b border-sidebar-border p-4', collapsed && 'justify-center px-2')}>
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[color:var(--gold)] text-sm font-bold text-black">
          {initials(company)}
        </div>
        {!collapsed ? (
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-sidebar-foreground">SFG Finance</p>
            <p className="truncate text-[11px] text-sidebar-foreground/60">&amp; Operations</p>
          </div>
        ) : null}
      </div>

      <nav className="flex-1 overflow-y-auto sfg-scroll py-2" aria-label="Main navigation">
        {MODULES.map((m) => {
          const isActive = m.key === active;
          const Icon = iconFor(m.key);
          return (
            <button
              key={m.key}
              onClick={() => go(m.key)}
              title={collapsed ? m.label : undefined}
              className={cn(
                'flex w-full items-center gap-3 px-4 py-2 text-left text-[13px] transition',
                isActive
                  ? 'bg-[color:var(--gold)]/15 font-semibold text-[color:var(--gold)]'
                  : 'text-sidebar-foreground/80 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
                collapsed && 'justify-center px-2'
              )}
            >
              <Icon className="h-4 w-4 shrink-0" />
              {!collapsed ? (
                <span className="min-w-0 flex-1 truncate">
                  <span className="mr-1.5 text-[10px] tabular text-sidebar-foreground/40">{String(m.n).padStart(2, '0')}</span>
                  {m.label}
                </span>
              ) : null}
            </button>
          );
        })}
      </nav>

      <div className="border-t border-sidebar-border p-3">
        <div className={cn('flex items-center gap-3', collapsed && 'justify-center')}>
          <div className={cn('flex h-8 w-8 items-center justify-center rounded-full bg-sidebar-accent text-xs font-semibold', collapsed && 'hidden')}>
            {initials(sessionName)}
          </div>
          {!collapsed ? (
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-medium">{sessionName}</p>
              <p className="truncate text-[10px] text-sidebar-foreground/50">{sessionRole ?? 'Administrator'}</p>
            </div>
          ) : null}
        </div>
        <div className={cn('mt-3 flex items-center', collapsed ? 'justify-center' : 'justify-between')}>
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 text-sidebar-foreground/70"
            aria-label="Toggle theme"
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          >
            {mounted && theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </Button>
          {!collapsed ? (
            <button
              className="flex items-center gap-1.5 text-[11px] text-sidebar-foreground/70 transition hover:text-sidebar-foreground"
              onClick={() => {
                void signOut({ redirect: false }).then(() => window.location.reload());
              }}
            >
              <LogIn className="h-3.5 w-3.5 rotate-180" /> Sign out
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
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[color:var(--gold)]/40 bg-[color:var(--gold-soft)]/60 px-4 py-2 text-xs">
      <p>
        <span className="font-semibold">Demo dataset loaded.</span> All demo records are flagged and never mix with real data. Explore freely, then purge
        them in <button className="underline" onClick={() => useNav.getState().go('settings')}>Settings → Demo data</button> before entering real records.
      </p>
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          variant="outline"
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
    </div>
  );
}
