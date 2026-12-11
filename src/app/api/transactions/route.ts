import { NextRequest } from 'next/server';
import { guard, ok, ApiError } from '@/server/api';
import { db } from '@/lib/db';
import { submitEntry } from '@/server/posting/dispatch';
import { findDuplicate } from '@/server/posting/duplicates';
import { n } from '@/lib/bigmoney';

// GET /api/transactions — searchable, sortable, filterable list.
// ?q=&type=&status=&divisionId=&customerId=&supplierId=&loanId=&from=&to=&page=&pageSize=&sort=&dir=
// POST /api/transactions — CSV import { csv } (income/expense rows only).

export const GET = guard(async (req: NextRequest) => {
  const u = new URL(req.url);
  const q = (u.searchParams.get('q') ?? '').toLowerCase().trim();
  const type = u.searchParams.get('type') ?? '';
  const status = u.searchParams.get('status') ?? '';
  const divisionId = u.searchParams.get('divisionId') ?? '';
  const customerId = u.searchParams.get('customerId') ?? '';
  const supplierId = u.searchParams.get('supplierId') ?? '';
  const loanId = u.searchParams.get('loanId') ?? '';
  const from = u.searchParams.get('from');
  const to = u.searchParams.get('to');
  const page = Math.max(1, parseInt(u.searchParams.get('page') ?? '1', 10) || 1);
  const isExport = u.searchParams.get('export') === '1';
  const pageSize = isExport ? 5000 : Math.min(200, Math.max(5, parseInt(u.searchParams.get('pageSize') ?? '50', 10) || 50));
  const sort = u.searchParams.get('sort') ?? 'date';
  const dir = u.searchParams.get('dir') === 'asc' ? 'asc' : 'desc';

  const where: Record<string, unknown> = {};
  if (type) where.type = type;
  if (status) where.status = status;
  else where.status = { in: ['POSTED', 'DRAFT', 'REVERSED'] };
  if (divisionId) where.divisionId = divisionId;
  if (customerId) where.customerId = customerId;
  if (supplierId) where.supplierId = supplierId;
  if (loanId) where.loanId = loanId;
  if (from || to) {
    where.date = {};
    if (from) (where.date as Record<string, unknown>).gte = new Date(from);
    if (to) (where.date as Record<string, unknown>).lte = new Date(to);
  }
  if (q) {
    where.OR = [
      { description: { contains: q } },
      { ref: { contains: q } },
      { externalRef: { contains: q } },
      { method: { contains: q } },
    ];
  }

  const total = await db.transaction.count({ where });
  const rows = await db.transaction.findMany({
    where,
    orderBy: [{ [sort]: dir } as never, { createdAt: 'desc' as never }],
    skip: (page - 1) * pageSize,
    take: pageSize,
  });

  // duplicate detection: same type+amount+description within 7 days of a POSTED row
  const duplicateOf: Record<string, string> = {};
  const postedAllRaw = await db.transaction.findMany({
    where: { status: 'POSTED', type: { in: ['EXPENSE', 'INCOME', 'FISH_PURCHASE', 'CUSTOMER_PAYMENT', 'SUPPLIER_PAYMENT'] } },
    select: { id: true, ref: true, type: true, amountCents: true, description: true, date: true },
  });
  const postedAll = postedAllRaw.map((t) => ({ ...t, amountCents: n(t.amountCents) }));
  for (const t of rows) {
    if (t.status !== 'POSTED') continue;
    const dup = findDuplicate(postedAll, { ...t, amountCents: n(t.amountCents) });
    if (dup) duplicateOf[t.id] = dup.ref;
  }

  return ok({ rows, total, page, pageSize, duplicateOf });
});

export const POST = guard(async (req: NextRequest, { session }) => {
  const body = await req.json().catch(() => null);
  const csv = String(body?.csv ?? '');
  if (!csv.trim()) throw new ApiError('Provide CSV content.');
  const actor = session?.user?.email ?? session?.email ?? 'admin';
  const lines = csv.trim().split(/\r?\n/);
  const header = lines.shift()?.split(',').map((h) => h.trim().toLowerCase());
  if (!header) throw new ApiError('CSV needs a header row.');
  const idx = (name: string) => header.indexOf(name);
  const iDate = idx('date');
  const iType = idx('type');
  const iAmount = idx('amount');
  const iCategory = idx('category');
  const iDescription = idx('description');
  const iMethod = idx('method');
  if (iDate < 0 || iAmount < 0) throw new ApiError('CSV must include date and amount columns.');

  const parseMoney = (s: string) => {
    const v = parseFloat(String(s).replace(/[MVR\s,]/gi, ''));
    return isFinite(v) ? Math.round(v * 100) : NaN;
  };
  const results: { row: number; ref?: string; error?: string; duplicateOf?: string }[] = [];
  const actor2 = actor;
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const cols = lines[i].split(',').map((c) => c.trim());
    const rowNo = i + 2;
    try {
      const amountCents = parseMoney(cols[iAmount]);
      if (!isFinite(amountCents) || amountCents <= 0) throw new ApiError('Invalid amount.');
      const type = (iType >= 0 ? cols[iType] : 'expense').toUpperCase().replace(/\s+/g, '_');
      const mappedType = type === 'INCOME' || type === 'OTHER_INCOME' ? 'INCOME' : 'EXPENSE';
      // duplicate detection against posted transactions (production detector)
      const candidateDate = new Date(cols[iDate]);
      const description = (iDescription >= 0 ? cols[iDescription] : 'Imported') || 'Imported';
      const postedRaw = await db.transaction.findMany({
        where: { status: 'POSTED', type: mappedType, amountCents, description },
        select: { id: true, ref: true, type: true, amountCents: true, description: true, date: true },
      });
      const postedSame = postedRaw.map((t) => ({ ...t, amountCents: n(t.amountCents) }));
      const existing = findDuplicate(postedSame, { id: '__import__', ref: '', type: mappedType, amountCents, description, date: candidateDate });
      if (existing) {
        results.push({ row: rowNo, error: `Possible duplicate of ${existing.ref} — skipped.`, duplicateOf: existing.ref });
        continue;
      }
      const bankAccounts = await db.bankAccount.findMany({ where: { isActive: true } });
      const method = (iMethod >= 0 ? cols[iMethod] : '') || 'Cash';
      const bank = bankAccounts.find((b) => b.name.toLowerCase().includes(method.toLowerCase())) ?? bankAccounts.find((b) => b.type === 'CASH') ?? bankAccounts[0];
      const categories = await db.account.findMany({ where: { type: 'EXPENSE', isActive: true } });
      const catName = (iCategory >= 0 ? cols[iCategory] : '').toLowerCase();
      const cat = categories.find((c) => c.name.toLowerCase().includes(catName) || c.code === catName);
      const res = await submitEntry(
        mappedType,
        {
          date: candidateDate,
          amountCents,
          expenseAccountId: mappedType === 'EXPENSE' ? (cat?.code ?? '5110') : undefined,
          incomeAccountId: mappedType === 'INCOME' ? (cat?.code ?? '4100') : undefined,
          bankAccountId: bank?.id,
          description,
        },
        { actor: actor2, draft: false }
      );
      results.push({ row: rowNo, ref: res.ref });
    } catch (e) {
      results.push({ row: rowNo, error: e instanceof Error ? e.message : 'Failed.' });
    }
  }
  return ok({ imported: results.filter((r) => r.ref).length, skipped: results.filter((r) => r.error).length, results });
});
