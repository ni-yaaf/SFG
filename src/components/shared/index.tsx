'use client';

import { ReactNode, useEffect, useId, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { fmtMVR, fmtKg, parseMoneyToCents, parseKgToGrams } from '@/lib/money';
import { statusTone } from '@/lib/types';
import { cn } from '@/lib/utils';
import { ArrowUpRight, Loader2 } from 'lucide-react';

// SFG — shared presentation, motion & form primitives used across all modules.

export function BrandMark({ size = 'md', className }: { size?: 'sm' | 'md' | 'lg'; className?: string }) {
  const dim = size === 'sm' ? 'h-8 w-8' : size === 'lg' ? 'h-11 w-11' : 'h-9 w-9';
  return (
    <div
      className={cn(
        'flex shrink-0 items-center justify-center rounded-lg border border-[color:var(--gold)]/50 bg-[#0F1A2E] shadow-xs',
        dim,
        className
      )}
      aria-hidden="true"
    >
      <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none">
        <path d="M12 3.5L20 12L12 20.5L4 12L12 3.5Z" stroke="var(--gold)" strokeWidth="1.6" strokeLinejoin="round" />
        <path d="M7.5 12H16.5" stroke="#F8FAFC" strokeWidth="1.5" strokeLinecap="round" />
        <circle cx="12" cy="12" r="2" fill="var(--gold)" />
      </svg>
    </div>
  );
}

export function AnimatedMoney({ cents, sign }: { cents: number; sign?: boolean }) {
  const [display, setDisplay] = useState(cents);
  const prevRef = useRef(cents);

  useEffect(() => {
    const startVal = prevRef.current;
    if (startVal === cents) return;
    const prefersReduced = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) {
      prevRef.current = cents;
      setDisplay(cents);
      return;
    }
    const duration = 320;
    const startTs = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const t = Math.min(1, (now - startTs) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      const val = Math.round(startVal + (cents - startVal) * eased);
      setDisplay(val);
      if (t < 1) {
        raf = requestAnimationFrame(step);
      } else {
        prevRef.current = cents;
      }
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [cents]);

  return <>{fmtMVR(display, { sign })}</>;
}

export function Money({ cents, className, sign, colored }: { cents: number | null | undefined; className?: string; sign?: boolean; colored?: boolean }) {
  if (cents === null || cents === undefined) return <span className={cn('tabular text-muted-foreground', className)}>—</span>;
  return (
    <span className={cn('tabular', colored ? (cents < 0 ? 'text-destructive' : 'text-[color:var(--olive)]') : '', className)}>
      {fmtMVR(cents, { sign })}
    </span>
  );
}

export function Kg({ grams, className }: { grams: number | null | undefined; className?: string }) {
  if (grams === null || grams === undefined) return <span className={cn('tabular text-muted-foreground', className)}>—</span>;
  return <span className={cn('tabular', className)}>{fmtKg(grams)}</span>;
}

export function StatCard({
  label,
  cents,
  valueText,
  hint,
  icon,
  tone = 'default',
  featured = false,
  progress,
  onClick,
}: {
  label: string;
  cents?: number | null;
  valueText?: string;
  hint?: string;
  icon?: ReactNode;
  tone?: 'default' | 'gold' | 'olive' | 'danger' | 'navy';
  featured?: boolean;
  progress?: { ratio: number; tone?: 'gold' | 'olive' | 'danger' | 'navy' };
  onClick?: () => void;
}) {
  const safeCents = cents ?? null;
  const toneCls =
    tone === 'gold'
      ? 'border-[color:var(--gold)]/35 bg-[color:var(--gold-soft)]/30'
      : tone === 'olive'
        ? 'border-[color:var(--olive)]/35 bg-[color:var(--olive-soft)]/30'
        : tone === 'danger'
          ? 'border-destructive/35 bg-destructive/5'
          : tone === 'navy'
            ? 'border-primary/25 bg-primary/5'
            : 'border-border/80 bg-card';

  const barTone =
    progress?.tone === 'olive'
      ? 'bg-[color:var(--olive)]'
      : progress?.tone === 'danger'
        ? 'bg-destructive'
        : progress?.tone === 'navy'
          ? 'bg-primary'
          : 'bg-[color:var(--gold)]';

  return (
    <Card
      className={cn(
        'gap-0 rounded-xl border py-0 shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition-[transform,border-color,background-color,box-shadow] duration-150 dark:shadow-[0_1px_3px_rgba(0,0,0,0.35)]',
        featured ? 'p-4 sm:p-5' : 'p-4',
        onClick && 'cursor-pointer hover:-translate-y-[1px] hover:border-[color:var(--gold)]/60 hover:bg-accent/30 hover:shadow-sm',
        toneCls
      )}
      onClick={onClick}
    >
      <div className="flex items-start justify-between gap-2">
        <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          {icon ? <span className="text-muted-foreground/80">{icon}</span> : null}
          {label}
        </span>
        {onClick ? <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground/65" /> : null}
      </div>
      <p className={cn('mt-2 font-semibold tracking-tight tabular', featured ? 'text-xl sm:text-2xl' : 'text-lg')}>
        {valueText !== undefined ? (
          valueText
        ) : safeCents === null ? (
          <span className="text-muted-foreground">—</span>
        ) : (
          <AnimatedMoney cents={safeCents} />
        )}
      </p>
      {progress ? (
        <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-muted/80">
          <motion.div
            initial={{ scaleX: 0 }}
            animate={{ scaleX: Math.max(0, Math.min(1, progress.ratio)) }}
            transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
            style={{ originX: 0 }}
            className={cn('h-full w-full rounded-full', barTone)}
          />
        </div>
      ) : null}
      {hint ? <p className="mt-1.5 truncate text-xs text-muted-foreground">{hint}</p> : null}
    </Card>
  );
}

export function SectionCard({
  title,
  description,
  action,
  icon,
  children,
  className,
  contentClassName,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  icon?: ReactNode;
  children: ReactNode;
  className?: string;
  contentClassName?: string;
}) {
  return (
    <Card className={cn('gap-0 overflow-hidden rounded-xl border border-border/80 bg-card py-0 shadow-[0_1px_2px_rgba(15,23,42,0.04)] dark:shadow-[0_1px_3px_rgba(0,0,0,0.35)]', className)}>
      <CardHeader className="border-b border-border/60 px-5 py-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <CardTitle className="flex items-center gap-2 text-[15px] font-semibold tracking-tight">
              {icon ? <span className="text-[color:var(--gold)]">{icon}</span> : null}
              <span>{title}</span>
            </CardTitle>
            {description ? <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{description}</p> : null}
          </div>
          {action ? <div className="shrink-0">{action}</div> : null}
        </div>
      </CardHeader>
      <CardContent className={cn('p-5', contentClassName)}>{children}</CardContent>
    </Card>
  );
}

export function SegmentedControl({
  value,
  onChange,
  options,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  options: { id: string; label: string }[];
  className?: string;
}) {
  const layoutGroupId = useId();
  return (
    <div className={cn('inline-flex flex-wrap items-center gap-1 rounded-lg border border-border/80 bg-muted/60 p-1', className)}>
      {options.map((opt) => {
        const active = value === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            onClick={() => onChange(opt.id)}
            className={cn(
              'relative whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
              active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'
            )}
          >
            {active ? (
              <motion.span
                layoutId={layoutGroupId}
                transition={{ type: 'spring', stiffness: 450, damping: 36 }}
                className="absolute inset-0 rounded-md bg-background shadow-xs"
              />
            ) : null}
            <span className="relative z-10">{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}

export function ChartTooltip({
  active,
  payload,
  label,
  valueFormatter,
}: {
  active?: boolean;
  payload?: { name?: string; value?: number; color?: string }[];
  label?: string;
  valueFormatter?: (v: number, name: string) => string;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border border-border bg-popover/95 px-3 py-2 text-xs text-popover-foreground shadow-lg backdrop-blur-sm">
      {label ? <p className="mb-1.5 font-semibold tracking-tight text-foreground">{label}</p> : null}
      <div className="space-y-1">
        {payload.map((entry, idx) => (
          <div key={idx} className="flex items-center justify-between gap-5">
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <span className="h-2 w-2 rounded-xs" style={{ backgroundColor: entry.color || 'var(--chart-1)' }} />
              {entry.name}
            </span>
            <span className="font-semibold tabular">
              {valueFormatter
                ? valueFormatter(Number(entry.value ?? 0), String(entry.name ?? ''))
                : fmtMVR(Number(entry.value ?? 0))}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function StatusBadge({ status }: { status: string }) {
  const tone = statusTone(status);
  const cls =
    tone === 'olive'
      ? 'border-[color:var(--olive)]/45 text-[color:var(--olive)] bg-[color:var(--olive-soft)]/50'
      : tone === 'destructive'
        ? 'border-destructive/45 text-destructive bg-destructive/10'
        : tone === 'secondary'
          ? 'border-border/70 bg-muted/50 text-muted-foreground'
          : 'border-[color:var(--gold)]/45 text-[color:var(--gold)] bg-[color:var(--gold-soft)]/45';
  return (
    <Badge variant="outline" className={cn('rounded-md px-1.5 py-0.5 text-[10px] font-medium tracking-wide uppercase', cls)}>
      {status}
    </Badge>
  );
}

export function EmptyState({ title, hint, action }: { title: string; hint?: string; action?: ReactNode }) {
  return (
    <div className="flex min-h-40 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border/80 bg-muted/20 p-8 text-center">
      <p className="text-sm font-semibold tracking-tight">{title}</p>
      {hint ? <p className="max-w-md text-xs leading-relaxed text-muted-foreground">{hint}</p> : null}
      {action ? <div className="mt-1">{action}</div> : null}
    </div>
  );
}

export function ModuleSkeleton({ kpis = 4 }: { kpis?: number }) {
  return (
    <div className="space-y-5">
      <div className={cn('grid gap-3', kpis === 3 ? 'sm:grid-cols-3' : 'sm:grid-cols-2 xl:grid-cols-4')}>
        {Array.from({ length: kpis }).map((_, i) => (
          <Card key={i} className="gap-2 rounded-xl border border-border/70 p-4 shadow-none">
            <Skeleton className="h-3.5 w-24" />
            <Skeleton className="mt-2 h-7 w-36" />
            <Skeleton className="mt-1 h-3 w-28" />
          </Card>
        ))}
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        <Card className="rounded-xl border border-border/70 p-5 shadow-none">
          <Skeleton className="h-4 w-44" />
          <Skeleton className="mt-2 h-3 w-64" />
          <Skeleton className="mt-5 h-56 w-full rounded-lg" />
        </Card>
        <Card className="rounded-xl border border-border/70 p-5 shadow-none">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="mt-2 h-3 w-56" />
          <Skeleton className="mt-5 h-56 w-full rounded-lg" />
        </Card>
      </div>
    </div>
  );
}

// ---------- form primitives ----------
export function MoneyInput({
  value,
  onChange,
  placeholder,
  id,
}: {
  value: string;
  onChange: (s: string) => void;
  placeholder?: string;
  id?: string;
}) {
  return (
    <div className="relative">
      <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 border-r border-border/70 pr-2 text-[11px] font-medium text-muted-foreground">
        MVR
      </span>
      <Input
        id={id}
        inputMode="decimal"
        className="pl-14 tabular"
        placeholder={placeholder ?? '0.00'}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

export function centsOf(value: string): number | null {
  return parseMoneyToCents(value);
}
export function gramsOf(value: string): number | null {
  return parseKgToGrams(value);
}

export function KgInput({ value, onChange, placeholder }: { value: string; onChange: (s: string) => void; placeholder?: string }) {
  return (
    <div className="relative">
      <Input inputMode="decimal" className="pr-11 tabular" placeholder={placeholder ?? '0.00'} value={value} onChange={(e) => onChange(e.target.value)} />
      <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 border-l border-border/70 pl-2 text-[11px] font-medium text-muted-foreground">
        kg
      </span>
    </div>
  );
}

export function DateInput({ value, onChange, id }: { value: string; onChange: (s: string) => void; id?: string }) {
  return <Input id={id} type="date" className="tabular" value={value} onChange={(e) => onChange(e.target.value)} />;
}

export function FieldLabel({ children, hint }: { children: ReactNode; hint?: string }) {
  return (
    <div className="mb-1.5">
      <Label className="text-xs font-medium text-foreground/90">{children}</Label>
      {hint ? <p className="mt-0.5 text-[11px] text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

export function OptionsSelect({
  value,
  onChange,
  options,
  placeholder,
  noneLabel,
}: {
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  placeholder?: string;
  noneLabel?: string;
}) {
  return (
    <Select value={value || undefined} onValueChange={(v) => onChange(v)}>
      <SelectTrigger className="w-full">
        <SelectValue placeholder={placeholder ?? 'Select…'} />
      </SelectTrigger>
      <SelectContent className="max-h-72">
        {noneLabel ? (
          <SelectItem value="">{noneLabel}</SelectItem>
        ) : null}
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

// ---------- confirmation ----------
export function ConfirmButton({
  label,
  title,
  description,
  confirmLabel,
  onConfirm,
  needText,
  variant = 'destructive',
  size,
  className,
}: {
  label: ReactNode;
  title: string;
  description: string;
  confirmLabel: string;
  onConfirm: () => Promise<void> | void;
  needText?: string;
  variant?: 'default' | 'destructive' | 'outline' | 'secondary' | 'ghost';
  size?: 'sm' | 'default';
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const ready = !needText || text.trim().toUpperCase() === needText;
  return (
    <>
      <Button variant={variant} size={size ?? 'sm'} className={className} onClick={() => setOpen(true)}>
        {label}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          {needText ? (
            <div>
              <FieldLabel hint={`Type “${needText}” to confirm.`}>Confirmation</FieldLabel>
              <Input value={text} onChange={(e) => setText(e.target.value)} placeholder={needText} />
            </div>
          ) : null}
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setOpen(false)} disabled={busy}>
              Cancel
            </Button>
            <Button
              variant={needText ? 'destructive' : 'default'}
              size="sm"
              disabled={!ready || busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await onConfirm();
                  setOpen(false);
                  setText('');
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : null}
              {confirmLabel}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function InlineSpinner({ label }: { label?: string }) {
  return (
    <div className="flex items-center gap-2.5 py-2 text-sm text-muted-foreground">
      <Loader2 className="h-4 w-4 animate-spin text-[color:var(--gold)]" />
      <span>{label ?? 'Loading…'}</span>
    </div>
  );
}
