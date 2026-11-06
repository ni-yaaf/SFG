import { NextRequest } from 'next/server';
import { guard, ok, ApiError } from '@/server/api';
import { db } from '@/lib/db';

// GET /api/transactions/[id] — full detail incl. journal entry, history, documents
export const GET = guard(async (_req: NextRequest, { params }) => {
  const { id } = await params;
  const t = await db.transaction.findUnique({ where: { id } });
  if (!t) throw new ApiError('Transaction not found.', 404);
  const je = t.journalEntryId
    ? await db.journalEntry.findUnique({ where: { id: t.journalEntryId }, include: { lines: true } })
    : null;
  const accounts = await db.account.findMany();
  const accById = new Map(accounts.map((a) => [a.id, a]));
  const documents = await db.document.findMany({ where: { transactionId: id } });
  const reversalOf = t.reversalOfId ? await db.transaction.findUnique({ where: { id: t.reversalOfId } }) : null;
  const reversedBy = t.reversedById ? await db.transaction.findUnique({ where: { id: t.reversedById } }) : null;
  return ok({
    transaction: t,
    journal: je
      ? {
          ...je,
          lines: je.lines.map((l) => ({
            ...l,
            accountCode: accById.get(l.accountId)?.code,
            accountName: accById.get(l.accountId)?.name,
          })),
        }
      : null,
    documents,
    history: {
      reversalOf: reversalOf ? { ref: reversalOf.ref, date: reversalOf.date, description: reversalOf.description } : null,
      reversedBy: reversedBy ? { ref: reversedBy.ref, date: reversedBy.date, description: reversedBy.description } : null,
    },
  });
});
