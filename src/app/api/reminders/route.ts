import { guard, ok } from '@/server/api';
import { db } from '@/lib/db';
import { daysBetween } from '@/lib/dates';
import { n } from '@/lib/bigmoney';

// GET /api/reminders — the full in-app reminder set + obligations calendar.
// Computed live from the ledger; never depends on external notification services.

export const GET = guard(async () => {
  const settings = await db.settings.findUnique({ where: { id: 'main' } });
  const today = new Date();
  const horizon = (days: number) => new Date(today.getTime() + days * 86400000);

  const items: {
    key: string;
    severity: 'overdue' | 'soon' | 'info';
    title: string;
    detail: string;
    date: Date | null;
    link: string;
  }[] = [];

  // loans
  const loans = await db.loan.findMany({ where: { status: 'ACTIVE' } });
  const installments = await db.loanInstallment.findMany({ where: { status: { in: ['PENDING', 'PARTIAL'] } } });
  const loanById = new Map(loans.map((l) => [l.id, l]));
  for (const i of installments) {
    const l = loanById.get(i.loanId);
    if (!l) continue;
    const open = n(i.principalCents) - n(i.paidPrincipalCents) + (n(i.interestCents) - n(i.paidInterestCents));
    if (open <= 0) continue;
    if (i.dueDate < today) {
      items.push({
        key: `loan-${i.id}`,
        severity: 'overdue',
        title: `Loan installment overdue — ${l.loanNo} (${l.counterparty})`,
        detail: `MVR ${(open / 100).toFixed(2)} was due ${i.dueDate.toISOString().slice(0, 10)}`,
        date: i.dueDate,
        link: 'loans',
      });
    } else if (i.dueDate <= horizon(settings?.notifyLoanDays ?? 7)) {
      items.push({
        key: `loan-${i.id}`,
        severity: 'soon',
        title: `Loan installment due — ${l.loanNo} (${l.counterparty})`,
        detail: `MVR ${(open / 100).toFixed(2)} due ${i.dueDate.toISOString().slice(0, 10)}`,
        date: i.dueDate,
        link: 'loans',
      });
    }
  }

  // overdue customer payments
  const sales = await db.sale.findMany({ where: { status: 'POSTED', onCreditCents: { gt: 0 } } });
  const custById = new Map((await db.customer.findMany()).map((c) => [c.id, c]));
  for (const s of sales) {
    const open = n(s.onCreditCents) - n(s.allocatedCents);
    if (open <= 0) continue;
    const overdue = s.dueDate ? s.dueDate < today : daysBetween(s.date, today) > (settings?.arOverdueDays ?? 30);
    if (overdue) {
      items.push({
        key: `ar-${s.id}`,
        severity: 'overdue',
        title: `Customer payment overdue — ${custById.get(s.customerId)?.name ?? '?'}`,
        detail: `MVR ${(open / 100).toFixed(2)} open on ${s.saleNo}`,
        date: s.dueDate,
        link: 'sales',
      });
    }
  }

  // agent settlements
  const shipments = await db.shipment.findMany();
  for (const s of shipments) {
    if (s.status === 'DISPATCHED' && s.dueDate && s.dueDate < today) {
      items.push({
        key: `shp-${s.id}`,
        severity: 'overdue',
        title: `Agent settlement overdue — ${custById.get(s.agentId)?.name ?? '?'}`,
        detail: `${s.shipNo} not settled (due ${s.dueDate.toISOString().slice(0, 10)})`,
        date: s.dueDate,
        link: 'shipments',
      });
    }
    if (s.status === 'SETTLED' && s.outstandingCents > 0 && s.dueDate && s.dueDate < today) {
      items.push({
        key: `shp-${s.id}-out`,
        severity: 'overdue',
        title: `Agent payment outstanding — ${custById.get(s.agentId)?.name ?? '?'}`,
        detail: `MVR ${(n(s.outstandingCents) / 100).toFixed(2)} outstanding on ${s.shipNo}`,
        date: s.dueDate,
        link: 'shipments',
      });
    }
  }

  // supplier payments due (open AP older than the notice window)
  const creditTx = await db.transaction.findMany({ where: { status: 'POSTED', method: 'Credit', supplierId: { not: null } } });
  const allocs = await db.allocation.findMany({ where: { kind: 'AP' } });
  const allocByTx = new Map<string, number>();
  for (const a of allocs) if (a.txId) allocByTx.set(a.txId, (allocByTx.get(a.txId) ?? 0) + n(a.amountCents));
  for (const t of creditTx) {
    const open = n(t.amountCents) - (allocByTx.get(t.id) ?? 0);
    if (open <= 0) continue;
    if (daysBetween(t.date, today) > (settings?.notifySupplierDays ?? 7)) {
      items.push({
        key: `ap-${t.id}`,
        severity: 'soon',
        title: 'Supplier payment pending',
        detail: `MVR ${(open / 100).toFixed(2)} open — ${t.description.slice(0, 50)}`,
        date: null,
        link: 'customers-suppliers',
      });
    }
  }

  // recurring due
  const rules = await db.recurringTx.findMany({ where: { isActive: true } });
  for (const r of rules) {
    if (r.endDate && r.nextRun > r.endDate) continue;
    if (r.nextRun <= horizon(settings?.notifyRecurringDays ?? 3)) {
      items.push({
        key: `rec-${r.id}`,
        severity: 'soon',
        title: `Recurring entry due — ${r.name}`,
        detail: `Next run ${r.nextRun.toISOString().slice(0, 10)}${r.amountMode === 'VARIABLE' ? ' (amount to be entered)' : ''}`,
        date: r.nextRun,
        link: 'recurring',
      });
    }
  }

  // unreconciled bank
  const unmatched = await db.statementLine.count({ where: { matchedLineId: null } });
  if (unmatched > 0) {
    items.push({
      key: 'bank-unreconciled',
      severity: 'soon',
      title: 'Bank reconciliation pending',
      detail: `${unmatched} statement line(s) without a matching book entry`,
      date: null,
      link: 'bank',
    });
  }

  // unpaid invoices due
  const invoices = await db.invoice.findMany({ where: { status: { in: ['ISSUED', 'PARTIAL'] } } });
  for (const i of invoices) {
    if (i.dueDate && i.dueDate <= horizon(7)) {
      items.push({
        key: `inv-${i.id}`,
        severity: i.dueDate < today ? 'overdue' : 'soon',
        title: `Invoice ${i.invoiceNo} ${i.dueDate < today ? 'overdue' : 'due soon'}`,
        detail: `${'MVR ' + ((n(i.totalCents) - n(i.paidCents)) / 100).toFixed(2)} open`,
        date: i.dueDate,
        link: 'invoices',
      });
    }
  }

  // backup reminder
  const lastBackup = settings?.lastBackupAt;
  if (!lastBackup || daysBetween(lastBackup, today) > (settings?.backupReminderDays ?? 7)) {
    items.push({
      key: 'backup',
      severity: 'info',
      title: 'Backup recommended',
      detail: lastBackup ? `Last export ${lastBackup.toISOString().slice(0, 10)}` : 'No backup exported yet',
      date: null,
      link: 'settings',
    });
  }

  // obligations calendar (next 60 days)
  const calendarStart = new Date(today.getFullYear(), today.getMonth(), 1);
  const calendar: { date: string; entries: { label: string; kind: string }[] }[] = [];
  for (let d = 0; d < 60; d++) {
    const day = new Date(calendarStart.getTime() + d * 86400000);
    const key = day.toISOString().slice(0, 10);
    const entries: { label: string; kind: string }[] = [];
    for (const i of installments) {
      if (i.dueDate.toISOString().slice(0, 10) === key) {
        const l = loanById.get(i.loanId);
        entries.push({ label: `Loan installment — ${l?.counterparty ?? ''}`, kind: 'loan' });
      }
    }
    for (const s of sales) {
      if (s.dueDate && s.dueDate.toISOString().slice(0, 10) === key && s.onCreditCents - s.allocatedCents > 0) {
        entries.push({ label: `Customer payment due — ${custById.get(s.customerId)?.name ?? ''}`, kind: 'ar' });
      }
    }
    for (const s of shipments) {
      if (s.dueDate && s.dueDate.toISOString().slice(0, 10) === key) {
        entries.push({ label: `Shipment settlement due — ${custById.get(s.agentId)?.name ?? ''}`, kind: 'shipment' });
      }
    }
    for (const i of invoices) {
      if (i.dueDate && i.dueDate.toISOString().slice(0, 10) === key) {
        entries.push({ label: `Invoice due — ${i.invoiceNo}`, kind: 'invoice' });
      }
    }
    for (const r of rules) {
      if (r.nextRun.toISOString().slice(0, 10) === key) entries.push({ label: `Recurring — ${r.name}`, kind: 'recurring' });
    }
    calendar.push({ date: key, entries });
  }

  const rank = { overdue: 0, soon: 1, info: 2 } as const;
  return ok({
    items: items.sort((a, b) => rank[a.severity] - rank[b.severity]),
    counts: { overdue: items.filter((i) => i.severity === 'overdue').length, soon: items.filter((i) => i.severity === 'soon').length, info: items.filter((i) => i.severity === 'info').length },
    calendar,
  });
});
