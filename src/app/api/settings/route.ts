import { NextRequest } from 'next/server';
import { guard, ok, ApiError } from '@/server/api';
import { db } from '@/lib/db';
import { hashPassword, verifyPassword } from '@/server/auth';
import { encryptSecret } from '@/lib/secure-store';

// GET /api/settings — settings (gemini key masked)
export const GET = guard(async () => {
  const s = await db.settings.findUnique({ where: { id: 'main' } });
  if (!s) return ok(null);
  const docs = await db.document.aggregate({ _sum: { sizeBytes: true } });
  const used = docs._sum.sizeBytes ?? 0;
  const cap = s.storageCapMb * 1024 * 1024;
  return ok({
    ...s,
    geminiApiKey: s.geminiApiKey ? 'configured (hidden)' : '',
    geminiEnvConfigured: Boolean(process.env.GEMINI_API_KEY),
    storage: { usedBytes: used, capBytes: cap, usagePct: cap ? Math.round((used / cap) * 100) : 0 },
  });
});

// PATCH /api/settings — update settings
export const PATCH = guard(async (req: NextRequest) => {
  const body = await req.json().catch(() => null);
  const data: Record<string, unknown> = {};
  const num = (v: unknown, min: number, max: number) => Math.min(max, Math.max(min, Math.round(Number(v))));
  if (body?.companyName !== undefined) data.companyName = String(body.companyName).slice(0, 120);
  if (body?.tradingName !== undefined) data.tradingName = String(body.tradingName).slice(0, 40);
  if (body?.address !== undefined) data.address = String(body.address).slice(0, 200);
  if (body?.phone !== undefined) data.phone = String(body.phone).slice(0, 60);
  if (body?.email !== undefined) data.email = String(body.email).slice(0, 120);
  if (body?.registrationNo !== undefined) data.registrationNo = String(body.registrationNo).slice(0, 60);
  if (body?.currencyCode !== undefined) data.currencyCode = String(body.currencyCode).slice(0, 8);
  if (body?.arOverdueDays !== undefined) data.arOverdueDays = num(body.arOverdueDays, 1, 365);
  if (body?.lowStockKg !== undefined) data.lowStockKg = num(body.lowStockKg, 1, 10000);
  if (body?.storageCapMb !== undefined) data.storageCapMb = num(body.storageCapMb, 5, 2048);
  if (body?.notifyLoanDays !== undefined) data.notifyLoanDays = num(body.notifyLoanDays, 1, 90);
  if (body?.notifyARDays !== undefined) data.notifyARDays = num(body.notifyARDays, 1, 90);
  if (body?.notifyShipmentDays !== undefined) data.notifyShipmentDays = num(body.notifyShipmentDays, 1, 90);
  if (body?.notifyRecurringDays !== undefined) data.notifyRecurringDays = num(body.notifyRecurringDays, 1, 60);
  if (body?.notifySupplierDays !== undefined) data.notifySupplierDays = num(body.notifySupplierDays, 1, 90);
  if (body?.backupReminderDays !== undefined) data.backupReminderDays = num(body.backupReminderDays, 1, 90);
  if (body?.theme !== undefined && ['light', 'dark', 'system'].includes(body.theme)) data.theme = body.theme;
  if (body?.aiProvider !== undefined && ['glm', 'gemini'].includes(body.aiProvider)) data.aiProvider = body.aiProvider;
  if (body?.geminiApiKey !== undefined) {
    const trimmedKey = String(body.geminiApiKey).trim();
    data.geminiApiKey = trimmedKey ? encryptSecret(trimmedKey) : '';
  }
  if (body?.geminiModel !== undefined) data.geminiModel = String(body.geminiModel).slice(0, 60);
  if (body?.newPassword) {
    const user = await db.user.findFirst();
    if (!user) throw new ApiError('No user account found.', 404);
    if (!body?.currentPassword || !verifyPassword(String(body.currentPassword), user.passwordHash)) {
      throw new ApiError('Current password is incorrect.');
    }
    if (String(body.newPassword).length < 8) throw new ApiError('New password must be at least 8 characters.');
    await db.user.update({ where: { id: user.id }, data: { passwordHash: hashPassword(String(body.newPassword)) } });
  }
  const updated = await db.settings.update({ where: { id: 'main' }, data });
  return ok({
    ...updated,
    geminiApiKey: updated.geminiApiKey ? 'configured (hidden)' : '',
    geminiEnvConfigured: Boolean(process.env.GEMINI_API_KEY),
  });
});
