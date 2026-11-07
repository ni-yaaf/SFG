import { NextRequest } from 'next/server';
import { guard, ok, ApiError } from '@/server/api';
import { db } from '@/lib/db';
import { getBankBook } from '@/server/reports/ledger';
import { n } from '@/lib/bigmoney';

// GET /api/reconciliation?accountId= — statement lines, book entries, matches, history
export const GET = guard(async (req: NextRequest) => {
  const accountId = new URL(req.url).searchParams.get('accountId');
  if (!accountId) throw new ApiError('accountId is required.');
  const account = await db.bankAccount.findUnique({ where: { id: accountId } });
  if (!account) throw new ApiError('Account not found.', 404);

  const stmt = await db.statementLine.findMany({ where: { accountId }, orderBy: { date: 'asc' } });
  const book = await getBankBook(accountId);
  const matchedLineIds = new Set(stmt.map((s) => s.matchedLineId).filter(Boolean) as string[]);

  const unmatchedStmt = stmt.filter((s) => !s.matchedLineId);
  const unmatchedBook = book.rows.filter((r) => !matchedLineIds.has(r.lineId));

  // auto-match suggestions: same amount, same direction, within 3 days
  const suggestions = unmatchedStmt.map((s) => {
    const candidates = unmatchedBook.filter((b) => {
      const amount = Math.abs(n(s.amountCents));
      const signed = n(s.amountCents) >= 0 ? b.inflow : b.outflow;
      return signed === amount && Math.abs(b.date.getTime() - s.date.getTime()) <= 3 * 86400000;
    });
    return { stmtId: s.id, description: s.description, date: s.date, amountCents: s.amountCents, candidates: candidates.slice(0, 3).map((c) => ({ lineId: c.lineId, memo: c.memo, date: c.date, ref: c.ref })) };
  }).filter((x) => x.candidates.length > 0);

  const history = await db.reconciliation.findMany({ where: { accountId }, orderBy: { periodEnd: 'desc' }, take: 12 });

  return ok({
    account: { id: account.id, name: account.name, type: account.type },
    statementLines: stmt,
    bookRows: book.rows.slice(-60).reverse(),
    totals: {
      statementCount: stmt.length,
      matched: stmt.length - unmatchedStmt.length,
      unmatchedStatement: unmatchedStmt.length,
      unmatchedBook: unmatchedBook.length,
    },
    unmatchedStatement: unmatchedStmt,
    unmatchedBook,
    suggestions,
    history,
    bookBalanceCents: book.closing,
  });
});

// POST /api/reconciliation — actions: import | match | unmatch | clear | confirm
export const POST = guard(async (req: NextRequest, { session }) => {
  const body = await req.json().catch(() => null);
  const action = String(body?.action ?? '');
  const accountId = String(body?.accountId ?? '');
  const actor = session?.user?.email ?? session?.email ?? 'admin';
  if (!accountId) throw new ApiError('accountId is required.');

  if (action === 'import') {
    const csv = String(body?.csv ?? '');
    if (!csv.trim()) throw new ApiError('Provide the bank statement CSV.');
    const lines = csv.trim().split(/\r?\n/);
    const header = (lines.shift() ?? '').split(',').map((h) => h.trim().toLowerCase());
    const idx = (n: string) => header.indexOf(n);
    const iDate = idx('date');
    const iDesc = idx('description') >= 0 ? idx('description') : idx('details');
    const iAmount = idx('amount') >= 0 ? idx('amount') : idx('withdrawal');
    const iDeposit = idx('deposit');
    if (iDate < 0) throw new ApiError('CSV must include a date column.');
    const importId = `imp-${Date.now()}`;
    const parseMoney = (s: string) => {
      const v = parseFloat(String(s).replace(/[MVR\s,()]/g, '').replace(/cr|dr/gi, ''));
      return isFinite(v) ? Math.round(v * 100) : NaN;
    };
    let count = 0;
    const rows: { date: Date; description: string; amountCents: number }[] = [];
    for (const line of lines) {
      if (!line.trim()) continue;
      const cols = line.split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
      const date = new Date(cols[iDate]);
      if (isNaN(date.getTime())) continue;
      let amount = NaN;
      if (iAmount >= 0 && cols[iAmount]) {
        const raw = cols[iAmount];
        amount = parseMoney(raw);
        if (/^\(.*\)$/.test(raw)) amount = -Math.abs(amount);
      } else if (iDeposit >= 0) {
        const dep = parseMoney(cols[iDeposit] ?? '');
        const wd = header.indexOf('withdrawal') >= 0 ? parseMoney(cols[header.indexOf('withdrawal')] ?? '') : NaN;
        amount = isFinite(dep) && dep !== 0 ? dep : -Math.abs(isFinite(wd) ? wd : NaN);
      }
      if (!isFinite(amount)) continue;
      rows.push({ date, description: iDesc >= 0 ? cols[iDesc] : 'Statement line', amountCents: amount });
    }
    for (const r of rows) {
      await db.statementLine.create({ data: { accountId, importId, ...r } });
      count++;
    }
    await db.auditLog.create({ data: { actor, action: 'CREATE', entity: 'StatementLine', entityId: importId, summary: `Imported ${count} statement lines` } });
    return ok({ imported: count, importId });
  }

  if (action === 'match') {
    const stmtId = String(body?.statementLineId ?? '');
    const lineId = String(body?.bookLineId ?? '');
    if (!stmtId || !lineId) throw new ApiError('statementLineId and bookLineId are required.');
    const stmt = await db.statementLine.findUnique({ where: { id: stmtId } });
    if (!stmt) throw new ApiError('Statement line not found.', 404);
    await db.statementLine.update({ where: { id: stmtId }, data: { matchedLineId: lineId } });
    return ok({ matched: true });
  }

  if (action === 'unmatch') {
    const stmtId = String(body?.statementLineId ?? '');
    await db.statementLine.update({ where: { id: stmtId }, data: { matchedLineId: null } });
    return ok({ unmatched: true });
  }

  if (action === 'clear') {
    await db.statementLine.deleteMany({ where: { accountId } });
    await db.auditLog.create({ data: { actor, action: 'DELETE', entity: 'StatementLine', entityId: accountId, summary: 'Cleared imported statement lines' } });
    return ok({ cleared: true });
  }

  if (action === 'confirm') {
    // explicit confirmation; never forced to balance
    const periodEnd = new Date(body?.periodEnd);
    const statementCents = Math.round(Number(body?.statementCents ?? 0));
    const notes = String(body?.notes ?? '');
    if (isNaN(periodEnd.getTime())) throw new ApiError('periodEnd is required.');
    if (!Number.isFinite(statementCents)) throw new ApiError('statementCents must be a number.');
    const book = await getBankBook(accountId);
    const differenceCents = statementCents - book.closing;
    if (differenceCents !== 0 && !notes.trim()) {
      throw new ApiError('There is a difference between the statement and the book. Describe the reason for finalising with a difference (or fix the unmatched entries first).');
    }
    const stmtLines = await db.statementLine.findMany({ where: { accountId } });
    const matched = stmtLines.filter((s) => s.matchedLineId).length;
    const rec = await db.reconciliation.create({
      data: {
        accountId,
        periodEnd,
        statementCents,
        bookCents: book.closing,
        differenceCents,
        status: 'CONFIRMED',
        confirmedAt: new Date(),
        notes,
        matchedCount: matched,
        unmatchedBookCount: book.rows.length - matched,
        unmatchedStmtCount: stmtLines.length - matched,
      },
    });
    await db.auditLog.create({
      data: { actor, action: 'CREATE', entity: 'Reconciliation', entityId: rec.id, summary: `Reconciliation confirmed — difference MVR ${(differenceCents / 100).toFixed(2)}` },
    });
    return ok(rec, 201);
  }

  throw new ApiError('action must be import | match | unmatch | clear | confirm.');
});
