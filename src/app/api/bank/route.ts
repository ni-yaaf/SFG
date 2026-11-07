import { NextRequest } from 'next/server';
import { guard, ok, ApiError } from '@/server/api';
import { db } from '@/lib/db';
import { submitEntry } from '@/server/posting/dispatch';
import { getBankBook } from '@/server/reports/ledger';
import { nextAccountCode, CASH_BAND, BANK_BAND } from '@/server/accounting/coa';
import { n } from '@/lib/bigmoney';

// GET /api/bank — accounts with live book balances + recent book entries
export const GET = guard(async () => {
  const accounts = await db.bankAccount.findMany({ where: { isActive: true }, orderBy: { createdAt: 'asc' } });
  const out: {
    id: string; name: string; type: string; bankName: string; accountNo: string; openingCents: number; bookBalanceCents: number;
    recent: { date: Date; ref: string; memo: string; inflow: number; outflow: number; balance: number; entryId: string; lineId: string }[];
  }[] = [];
  for (const a of accounts) {
    const book = a.accountId ? await getBankBook(a.id) : { rows: [], closing: 0 };
    const books = book.rows.slice(-25).reverse();
    out.push({
      ...a,
      openingCents: n(a.openingCents),
      bookBalanceCents: book.closing,
      recent: books.map((r) => ({ ...r, memo: r.memo })),
    });
  }
  return ok({ rows: out });
});

// POST /api/bank — create an account, or a bank operation (deposit/withdrawal/transfer/charge/interest)
export const POST = guard(async (req: NextRequest, { session }) => {
  const body = await req.json().catch(() => null);
  const actor = session?.user?.email ?? session?.email ?? 'admin';

  if (body?.action === 'create') {
    const name = String(body?.name ?? '').trim();
    if (!name) throw new ApiError('Account name is required.');
    const type = body?.type === 'BANK' ? 'BANK' : 'CASH';
    const currency = body?.currency === 'USD' ? 'USD' : 'MVR';
    const openingCents = Math.max(0, Math.round(Number(body?.openingCents ?? 0)));
    const created = await db.$transaction(async (tx) => {
      const code = await nextAccountCode(tx, type === 'CASH' ? CASH_BAND : BANK_BAND, type);
      const gl = await tx.account.create({
        data: { code, name: currency === 'USD' ? `${name} (USD)` : name, type: 'ASSET', category: type === 'CASH' ? 'CASH' : 'BANK' },
      });
      const bank = await tx.bankAccount.create({
        data: {
          name,
          type,
          currency,
          bankName: String(body?.bankName ?? ''),
          accountNo: String(body?.accountNo ?? ''),
          accountId: gl.id,
          openingCents,
        },
      });
      if (openingCents > 0) {
        const { createPostedJournal } = await import('@/server/accounting/engine');
        const openingEquity = await tx.account.findUnique({ where: { code: '3900' } });
        if (openingEquity) {
          await createPostedJournal(tx, {
            date: new Date(),
            memo: `Opening balance — ${name}`,
            sourceModule: 'OPENING',
            sourceType: 'OPENING_BALANCE',
            sourceId: bank.id,
            lines: [
              { accountId: gl.id, debit: openingCents, bankAccountId: bank.id, memo: 'Opening balance' },
              { accountId: openingEquity.id, credit: openingCents, memo: 'Opening balance equity' },
            ],
          });
        }
      }
      await tx.auditLog.create({ data: { actor, action: 'CREATE', entity: 'BankAccount', entityId: bank.id, summary: `Account ${name} (${type}${currency === 'USD' ? ', USD' : ''}) created` } });
      return bank;
    });
    return ok(created, 201);
  }

  const type = String(body?.type ?? '');
  if (!['BANK_DEPOSIT', 'BANK_WITHDRAWAL', 'TRANSFER', 'BANK_CHARGE', 'BANK_INTEREST'].includes(type)) {
    throw new ApiError('Unknown bank operation.');
  }
  try {
    const res = await submitEntry(type, body?.payload, { actor });
    return ok(res, 201);
  } catch (e) {
    throw new ApiError(e instanceof Error ? e.message : 'Operation failed.', 400);
  }
});
