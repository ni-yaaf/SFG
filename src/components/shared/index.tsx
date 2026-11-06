'use client';

import { ReactNode, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { fmtMVR, fmtKg, parseMoneyToCents, parseKgToGrams } from '@/lib/money';
import { statusTone } from '@/lib/types';
import { cn } from '@/lib/utils';
import { Loader2 } from 'lucide-react';

// SFG — shared presentation & form primitives used by all modules.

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
  hint,
  tone = 'default',
  onClick,
}: {
  label: string;
  cents?: number | null;
  hint?: string;
  tone?: 'default' | 'gold' | 'olive' | 'danger' | 'navy';
  onClick?: () => void;
}) {
  const safeCents = cents ?? null;
  const toneCls =
    tone === 'gold'
      ? 'border-[color:var(--gold)]/40 bg-[color:var(--gold-soft)]/40'
      : tone === 'olive'
        ? 'border-[color:var(--olive)]/40 bg-[color:var(--olive-soft)]/40'
        : tone === 'danger'
          ? 'border-destructive/40 bg-destructive/5'
          : tone === 'navy'
            ? 'border-primary/30 bg-primary/5'
            : '';
  return (
    <Card className={cn('p-4', onClick && 'cursor-pointer transition hover:border-[color:var(--gold)]/50', toneCls)} onClick={onClick}>
      <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className="mt-1 text-lg font-semibold tabular">
        {safeCents === null ? <span className="text-muted-foreground">—</span> : fmtMVR(safeCents)}
      </p>
      {hint ? <p className="mt-1 text-xs text-muted-foreground">{hint}</p> : null}
    </Card>
  );
}

export function SectionCard({
  title,
  description,
  action,
  children,
  className,
  contentClassName,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  contentClassName?: string;
}) {
  return (
    <Card className={cn('p-0', className)}>
      <CardHeader className="p-4 pb-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="text-base">{title}</CardTitle>
            {description ? <p className="mt-0.5 text-xs text-muted-foreground">{description}</p> : null}
          </div>
          {action}
        </div>
      </CardHeader>
      <CardContent className={cn('p-4 pt-2', contentClassName)}>{children}</CardContent>
    </Card>
  );
}

export function StatusBadge({ status }: { status: string }) {
  const tone = statusTone(status);
  const cls =
    tone === 'olive'
      ? 'border-[color:var(--olive)]/50 text-[color:var(--olive)] bg-[color:var(--olive-soft)]/50'
      : tone === 'destructive'
        ? 'border-destructive/50 text-destructive'
        : tone === 'secondary'
          ? 'text-muted-foreground'
          : '';
  return <Badge variant="outline" className={cn('uppercase tracking-wide text-[10px]', cls)}>{status}</Badge>;
}

export function EmptyState({ title, hint, action }: { title: string; hint?: string; action?: ReactNode }) {
  return (
    <div className="flex min-h-40 flex-col items-center justify-center gap-2 rounded-lg border border-dashed p-8 text-center">
      <p className="text-sm font-medium">{title}</p>
      {hint ? <p className="max-w-md text-xs text-muted-foreground">{hint}</p> : null}
      {action}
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
      <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">MVR</span>
      <Input
        id={id}
        inputMode="decimal"
        className="pl-12 tabular"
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
      <Input inputMode="decimal" className="pr-12 tabular" placeholder={placeholder ?? '0.00'} value={value} onChange={(e) => onChange(e.target.value)} />
      <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">kg</span>
    </div>
  );
}

export function DateInput({ value, onChange, id }: { value: string; onChange: (s: string) => void; id?: string }) {
  return <Input id={id} type="date" value={value} onChange={(e) => onChange(e.target.value)} />;
}

export function FieldLabel({ children, hint }: { children: ReactNode; hint?: string }) {
  return (
    <div className="mb-1">
      <Label className="text-xs font-medium">{children}</Label>
      {hint ? <p className="text-[11px] text-muted-foreground">{hint}</p> : null}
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
    <div className="flex items-center gap-2 text-sm text-muted-foreground">
      <Loader2 className="h-4 w-4 animate-spin" />
      {label ?? 'Loading…'}
    </div>
  );
}
