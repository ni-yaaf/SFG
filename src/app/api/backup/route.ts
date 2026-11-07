import { NextRequest } from 'next/server';
import { guard, ok, ApiError } from '@/server/api';
import { db } from '@/lib/db';

// GET /api/backup — full JSON export of every table (portable, restorable)
export const GET = guard(async () => {
  const tables = [
    'user', 'settings', 'division', 'account', 'bankAccount',
    'journalEntry', 'journalLine', 'transaction',
    'customer', 'supplier', 'fishSpecies',
    'fishingTrip', 'tripCatch', 'inventoryMove',
    'sale', 'saleLine', 'invoice', 'allocation',
    'shipment', 'shipmentLine', 'shipmentPayment',
    'loan', 'loanInstallment', 'loanPayment',
    'statementLine', 'reconciliation',
    'asset', 'depRun', 'maintenanceLog',
    'recurringTx', 'recurringRun',
    'document', 'budget', 'aiMessage',
    'selfTestRun', 'counter', 'exchangeRate',
  ] as const;
  const data: Record<string, unknown[]> = {};
  for (const t of tables) {
    // @ts-expect-error dynamic model access
    data[t] = await db[t].findMany();
  }
  await db.settings.update({ where: { id: 'main' }, data: { lastBackupAt: new Date() } }).catch(() => undefined);
  return ok({
    format: 'sfg-backup',
    version: 1,
    exportedAt: new Date().toISOString(),
    note: 'Documents (binary files) are not embedded — download them separately from the Documents module. Everything else is included.',
    tables: data,
  });
});

// POST /api/backup — restore (requires confirmation string) or reset-demo flag
export const POST = guard(async (req: NextRequest, { session }) => {
  const body = await req.json().catch(() => null);
  if (body?.action === 'restore') {
    if (body?.confirm !== 'RESTORE') {
      throw new ApiError('Type RESTORE to confirm. This replaces ALL current data.');
    }
    const payload = body?.backup;
    if (!payload?.tables) throw new ApiError('backup payload is required (use the export from this app).');
    const actor = session?.user?.email ?? session?.email ?? 'admin';
    const order = [
      'counter', 'user', 'settings', 'division', 'account', 'bankAccount',
      'journalEntry', 'journalLine', 'transaction',
      'customer', 'supplier', 'fishSpecies',
      'fishingTrip', 'tripCatch', 'inventoryMove',
      'sale', 'saleLine', 'invoice', 'allocation',
      'shipment', 'shipmentLine', 'shipmentPayment',
      'loan', 'loanInstallment', 'loanPayment',
      'statementLine', 'reconciliation',
      'asset', 'depRun', 'maintenanceLog',
      'recurringTx', 'recurringRun',
      'document', 'budget', 'aiMessage', 'exchangeRate',
    ] as const;
    await db.$transaction(async (tx) => {
      // wipe in reverse dependency order
      for (const t of [...order].reverse()) {
        // @ts-expect-error dynamic model access
        await tx[t].deleteMany();
      }
      for (const t of order) {
        const rows = payload.tables[t];
        if (!Array.isArray(rows) || rows.length === 0) continue;
        for (const r of rows) {
          // @ts-expect-error dynamic model access
          await tx[t].create({ data: r });
        }
      }
      await tx.auditLog.create({
        data: { actor, action: 'RESTORE', entity: 'System', summary: `Restored backup exported ${payload.exportedAt ?? '?'}` },
      });
    }, { timeout: 120000 });
    return ok({ restored: true, tables: order.length });
  }
  throw new ApiError('action must be restore.');
});
