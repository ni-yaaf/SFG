import { db } from '@/lib/db';
import { guard, ok } from '@/server/api';

// GET /api/app-context — one call that bootstraps the whole SPA:
// session, settings, divisions, GL accounts, bank accounts, species, counts.

export const GET = guard(async (_req, { session }) => {
  const settings = await db.settings.findUnique({ where: { id: 'main' } });
  const divisions = await db.division.findMany({ orderBy: { createdAt: 'asc' } });
  const accounts = await db.account.findMany({ where: { isActive: true }, orderBy: { code: 'asc' } });
  const bankAccounts = await db.bankAccount.findMany({ where: { isActive: true }, orderBy: { createdAt: 'asc' } });
  const species = await db.fishSpecies.findMany({ where: { isActive: true }, orderBy: { name: 'asc' } });
  const customers = await db.customer.findMany({ where: { isActive: true }, orderBy: { name: 'asc' } });
  const suppliers = await db.supplier.findMany({ where: { isActive: true }, orderBy: { name: 'asc' } });
  const counts = {
    drafts: await db.transaction.count({ where: { status: 'DRAFT' } }),
    documents: await db.document.count(),
  };
  const storageBytes = await db.document.aggregate({ _sum: { sizeBytes: true } });
  return ok({
    session: { name: session?.user?.name ?? session?.name, email: session?.user?.email ?? session?.email },
    settings,
    divisions,
    accounts: accounts.map((a) => ({ id: a.id, code: a.code, name: a.name, type: a.type, category: a.category })),
    bankAccounts: bankAccounts.map((b) => ({ id: b.id, name: b.name, type: b.type, bankName: b.bankName, accountNo: b.accountNo, currency: b.currency })),
    species,
    customers,
    suppliers,
    counts,
    storageUsedBytes: storageBytes._sum.sizeBytes ?? 0,
  });
});
