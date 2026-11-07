import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { hashPassword } from '@/server/auth';
import { seedCoa, nextAccountCode, CASH_BAND, BANK_BAND } from '@/server/accounting/coa';
import { createPostedJournal } from '@/server/accounting/engine';
import { fxToBase } from '@/server/accounting/fx';

// SFG — first-run setup wizard. Creates the administrator, company settings,
// chart of accounts, the Fishing & Fish Sales division, default species,
// cash/bank accounts (with opening balances posted to Opening Balance Equity)
// and optionally loads the labelled demo dataset.

// Light in-memory limiter: setup is only reachable before the first user
// exists; this throttles abuse of the wizard in that window. (Instance-local;
// a serious brute-force shield belongs to the hosting layer / reverse proxy.)
const SETUP_WINDOW_MS = 10 * 60 * 1000;
const SETUP_MAX_ATTEMPTS = 10;
const setupAttempts = new Map<string, { n: number; first: number }>();
function setupRateLimited(key: string): boolean {
  const now = Date.now();
  const a = setupAttempts.get(key);
  if (!a || now - a.first > SETUP_WINDOW_MS) {
    setupAttempts.set(key, { n: 1, first: now });
    return false;
  }
  a.n += 1;
  return a.n > SETUP_MAX_ATTEMPTS;
}

const setupSchema = z.object({
  admin: z.object({
    name: z.string().min(2, 'Your name is required.'),
    email: z.string().email('A valid email is required.'),
    password: z.string().min(8, 'Password must be at least 8 characters.'),
  }),
  company: z.object({
    name: z.string().default('Saimaa Family Group'),
    address: z.string().default('Velidhoo, Noonu Atoll, Maldives'),
    phone: z.string().default(''),
    email: z.string().default(''),
  }),
  accounts: z
    .array(
      z.object({
        name: z.string().min(1, 'Account name is required.'),
        type: z.enum(['CASH', 'BANK']),
        bankName: z.string().default(''),
        accountNo: z.string().default(''),
        openingCents: z.number().int().min(0).default(0),
        // USD accounts hold US dollars; their opening balance is entered in USD
        // and converted at openingRateBp (MVR per 1 USD × 10,000).
        currency: z.enum(['MVR', 'USD']).default('MVR'),
        openingRateBp: z.number().int().positive().optional().nullable(),
      })
    )
    .default([]),
  loadDemo: z.boolean().default(false),
});

export async function GET() {
  const userCount = await db.user.count();
  const settings = await db.settings.findUnique({ where: { id: 'main' } });
  return NextResponse.json({
    needed: userCount === 0,
    hasSettings: !!settings,
    demoLoaded: settings?.demoLoaded ?? false,
  });
}

export async function POST(req: NextRequest) {
  const ip = (req.headers.get('x-forwarded-for') ?? 'local').split(',')[0].trim();
  if (setupRateLimited(ip)) {
    return NextResponse.json({ error: 'Too many setup attempts. Try again in a few minutes.' }, { status: 429 });
  }
  const existing = await db.user.count();
  if (existing > 0) {
    return NextResponse.json({ error: 'Setup already completed. Sign in instead.' }, { status: 409 });
  }
  const body = await req.json().catch(() => null);
  const parsed = setupSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid setup data.' }, { status: 400 });
  }
  const p = parsed.data;
  let demoError: string | null = null;

  // a USD account with an opening balance needs the rate used — validate
  // before anything is created so the wizard can show an actionable message
  for (const acc of p.accounts) {
    if (acc.currency === 'USD' && acc.openingCents > 0) {
      const r = acc.openingRateBp ?? 0;
      if (r < 10000 || r > 1000000) {
        return NextResponse.json(
          { error: `“${acc.name}”: a USD opening balance needs the exchange rate used (MVR per 1 USD, e.g. 15.42).` },
          { status: 400 }
        );
      }
    }
  }

  await db.$transaction(async (tx) => {
    await tx.settings.create({
      data: {
        id: 'main',
        companyName: p.company.name,
        tradingName: 'SFG',
        address: p.company.address,
        phone: p.company.phone,
        email: p.company.email,
      },
    });
    await tx.user.create({
      data: {
        name: p.admin.name,
        email: p.admin.email.toLowerCase().trim(),
        passwordHash: hashPassword(p.admin.password),
        role: 'ADMIN',
      },
    });
    await seedCoa(tx);
    await tx.division.create({
      data: {
        code: 'FISH',
        name: 'Fishing & Fish Sales',
        description: 'SFG core division: fishing trips, fish sales and agent shipments.',
        status: 'ACTIVE',
        allocation: 100,
        isDefault: true,
      },
    });
    const species = [
      { name: 'Skipjack Tuna', localName: 'Kalhubilamas' },
      { name: 'Yellowfin Tuna', localName: 'Reethibodu' },
      { name: 'Bigeye Scad', localName: 'Mushimas' },
      { name: 'Rainbow Runner', localName: 'Bodufolhu' },
      { name: 'Mahi-Mahi', localName: '' },
      { name: 'Grouper', localName: 'Faana' },
      { name: 'Red Snapper', localName: 'Ginimas' },
    ];
    for (const s of species) {
      await tx.fishSpecies.create({ data: { name: s.name, localName: s.localName } });
    }
    const accounts = await tx.account.findMany();
    const byCode = new Map(accounts.map((a) => [a.code, a]));
    const openingEquity = byCode.get('3900')!;
    for (const acc of p.accounts) {
      const code = await nextAccountCode(tx, acc.type === 'CASH' ? CASH_BAND : BANK_BAND, acc.type);
      const gl = await tx.account.create({
        data: { code, name: acc.name, type: 'ASSET', category: acc.type === 'CASH' ? 'CASH' : 'BANK' },
      });
      // USD account: the opening amount is USD; book value converts at the
      // given rate and the bank line carries the USD amount + rate so the
      // account is revaluable (4211) and exchangeable from day one.
      const isUsd = acc.currency === 'USD';
      const openingBaseCents =
        isUsd && acc.openingCents > 0 ? Number(fxToBase(acc.openingCents, acc.openingRateBp!)) : acc.openingCents;
      const bank = await tx.bankAccount.create({
        data: {
          name: acc.name,
          type: acc.type,
          bankName: acc.bankName,
          accountNo: acc.accountNo,
          accountId: gl.id,
          openingCents: openingBaseCents,
          currency: isUsd ? 'USD' : 'MVR',
        },
      });
      if (openingBaseCents > 0) {
        await createPostedJournal(tx, {
          date: new Date(),
          memo: `Opening balance — ${acc.name}${isUsd ? ` (USD ${(acc.openingCents / 100).toFixed(2)} @ ${(acc.openingRateBp! / 10000).toFixed(4)})` : ''}`,
          sourceModule: 'OPENING',
          sourceType: 'OPENING_BALANCE',
          sourceId: bank.id,
          lines: [
            {
              accountId: gl.id,
              debit: openingBaseCents,
              bankAccountId: bank.id,
              memo: 'Opening balance',
              ...(isUsd ? { currency: 'USD', fcCents: acc.openingCents, fxRateBp: acc.openingRateBp! } : {}),
            },
            { accountId: openingEquity.id, credit: openingBaseCents, memo: 'Opening balance equity' },
          ],
        });
      }
    }
    await tx.auditLog.create({
      data: {
        actor: p.admin.email,
        action: 'SETUP',
        entity: 'System',
        summary: `Initial setup completed — admin ${p.admin.email}, ${p.accounts.length} cash/bank account(s)`,
      },
    });
  });

  if (p.loadDemo) {
    try {
      const { seedDemoData } = await import('@/server/demo/seed');
      const result = await seedDemoData();
      demoError = result.error ?? null;
    } catch (e) {
      demoError = e instanceof Error ? e.message : String(e);
    }
  }

  return NextResponse.json({ ok: true, demoLoaded: p.loadDemo && !demoError, demoError });
}
