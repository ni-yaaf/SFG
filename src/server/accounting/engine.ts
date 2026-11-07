import type { Prisma } from '@prisma/client';
import { n } from '@/lib/bigmoney';
import { fxToBase, BASE_CURRENCY } from './fx';

// SFG — double-entry engine. Invariants enforced here and nowhere bypassed:
//  1. Every posted journal entry has sum(debits) === sum(credits) (integer cents,
//     base currency MVR — foreign-currency lines are converted at entry).
//  2. Every line carries exactly one non-zero side.
//  3. Total of an entry must be > 0.
//  4. Journal entries are immutable once posted — corrections are mirrored
//     reversing entries linked to the original.
//  5. A foreign-currency line stores currency + fcCents + fxRateBp and its
//     MVR book amount must equal fcCents converted at fxRateBp (±2 cents).
// Balances/reports are ALWAYS derived from posted JournalLines. Nothing else
// stores authoritative balances.

type Client = Prisma.TransactionClient;

export interface LineSpec {
  accountId: string;
  debit?: number; // cents, MVR book value (base currency)
  credit?: number;
  currency?: string; // transaction currency ('MVR' default, 'USD')
  fcCents?: number; // original amount in `currency` cents; required when currency != MVR
  fxRateBp?: number; // MVR per 1 unit of `currency` × 10,000; required when currency != MVR
  partyType?: 'CUSTOMER' | 'SUPPLIER';
  partyId?: string;
  bankAccountId?: string;
  loanId?: string;
  shipmentId?: string;
  tripId?: string;
  saleId?: string;
  invoiceId?: string;
  assetId?: string;
  speciesId?: string;
  recurringId?: string;
  memo?: string;
}

export interface JournalSpec {
  date: Date;
  memo: string;
  divisionId?: string | null;
  divisionScope?: string; // DIVISION | SHARED | HEAD_OFFICE
  sourceModule: string;
  sourceType: string;
  sourceId?: string;
  lines: LineSpec[];
  isDemo?: boolean;
}

export class AccountingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AccountingError';
  }
}

export function assertBalanced(lines: LineSpec[]): void {
  if (!lines.length) throw new AccountingError('A journal entry requires at least one line.');
  let dr = 0;
  let cr = 0;
  for (const l of lines) {
    const d = l.debit ?? 0;
    const c = l.credit ?? 0;
    if (d < 0 || c < 0) throw new AccountingError('Journal line amounts cannot be negative.');
    if (d > 0 && c > 0) throw new AccountingError('A journal line cannot be both a debit and a credit.');
    if (d === 0 && c === 0) throw new AccountingError('Every journal line needs a debit or a credit amount.');
    if (!l.accountId) throw new AccountingError('Journal line missing account.');
    validateFxLine(l);
    dr += d;
    cr += c;
  }
  if (dr === 0) throw new AccountingError('Journal entry total must be greater than zero.');
  if (dr !== cr) {
    throw new AccountingError(
      `Unbalanced journal entry: debits ${(dr / 100).toFixed(2)} vs credits ${(cr / 100).toFixed(2)} MVR. The entry was rejected.`
    );
  }
}

/** Foreign-currency lines must carry their original amount, the rate used, and
 *  an MVR book value consistent with that rate (±2 cents rounding tolerance). */
export function validateFxLine(l: LineSpec): void {
  const cur = l.currency ?? BASE_CURRENCY;
  if (cur === BASE_CURRENCY) return;
  if (cur !== 'USD') throw new AccountingError(`Unsupported currency "${cur}". Only MVR and USD are available.`);
  const fc = l.fcCents ?? 0;
  const rate = l.fxRateBp ?? 0;
  if (fc <= 0) throw new AccountingError('A USD journal line needs its original USD amount.');
  if (rate <= 0) throw new AccountingError('A USD journal line needs the exchange rate used.');
  const book = Math.max(l.debit ?? 0, l.credit ?? 0);
  const expected = Number(fxToBase(fc, rate));
  if (Math.abs(book - expected) > 2) {
    throw new AccountingError(
      `USD line book value MVR ${(book / 100).toFixed(2)} does not match USD ${(fc / 100).toFixed(2)} at rate ${(rate / 10000).toFixed(4)} (expected ~MVR ${(expected / 100).toFixed(2)}).`
    );
  }
}

export async function createPostedJournal(tx: Client, spec: JournalSpec) {
  assertBalanced(spec.lines);
  const ref = await import('../refs').then((m) => m.nextRef(tx, 'JE', spec.date));
  const entry = await tx.journalEntry.create({
    data: {
      ref,
      date: spec.date,
      memo: spec.memo,
      status: 'POSTED',
      divisionId: spec.divisionId ?? null,
      divisionScope: spec.divisionScope ?? (spec.divisionId ? 'DIVISION' : 'HEAD_OFFICE'),
      sourceModule: spec.sourceModule,
      sourceType: spec.sourceType,
      sourceId: spec.sourceId ?? null,
      postedAt: new Date(),
      isDemo: spec.isDemo ?? false,
    },
  });
  for (const l of spec.lines) {
    validateFxLine(l);
    await tx.journalLine.create({
      data: {
        entryId: entry.id,
        accountId: l.accountId,
        debitCents: l.debit ?? 0,
        creditCents: l.credit ?? 0,
        currency: l.currency ?? BASE_CURRENCY,
        fcCents: l.fcCents != null ? l.fcCents : null,
        fxRateBp: l.fxRateBp != null ? l.fxRateBp : null,
        partyType: l.partyType ?? null,
        partyId: l.partyId ?? null,
        bankAccountId: l.bankAccountId ?? null,
        loanId: l.loanId ?? null,
        shipmentId: l.shipmentId ?? null,
        tripId: l.tripId ?? null,
        saleId: l.saleId ?? null,
        invoiceId: l.invoiceId ?? null,
        assetId: l.assetId ?? null,
        speciesId: l.speciesId ?? null,
        recurringId: l.recurringId ?? null,
        memo: l.memo ?? '',
        // line-level isDemo mirrors entry for purge; JournalLine has no isDemo column
      },
    });
  }
  return entry;
}

export async function reverseJournal(
  tx: Client,
  originalEntryId: string,
  opts: { date: Date; memo?: string; isDemo?: boolean }
) {
  const orig = await tx.journalEntry.findUnique({ where: { id: originalEntryId } });
  if (!orig) throw new AccountingError('Original journal entry not found.');
  if (orig.status !== 'POSTED') throw new AccountingError('Only posted entries can be reversed.');
  if (orig.reversedById) throw new AccountingError('This entry has already been reversed.');
  const origLines = await tx.journalLine.findMany({ where: { entryId: originalEntryId } });
  const mirrored: LineSpec[] = origLines.map((l) => ({
    accountId: l.accountId,
    debit: n(l.creditCents), // swap sides
    credit: n(l.debitCents),
    // keep the foreign-currency dimension so a reversal nets out USD too
    currency: l.currency,
    fcCents: l.fcCents == null ? undefined : n(l.fcCents),
    fxRateBp: l.fxRateBp ?? undefined,
    partyType: (l.partyType as 'CUSTOMER' | 'SUPPLIER') ?? undefined,
    partyId: l.partyId ?? undefined,
    bankAccountId: l.bankAccountId ?? undefined,
    loanId: l.loanId ?? undefined,
    shipmentId: l.shipmentId ?? undefined,
    tripId: l.tripId ?? undefined,
    saleId: l.saleId ?? undefined,
    invoiceId: l.invoiceId ?? undefined,
    assetId: l.assetId ?? undefined,
    speciesId: l.speciesId ?? undefined,
    memo: l.memo ?? undefined,
  }));
  const reversal = await createPostedJournal(tx, {
    date: opts.date,
    memo: opts.memo ?? `Reversal of ${orig.ref}`,
    divisionId: orig.divisionId,
    divisionScope: orig.divisionScope,
    sourceModule: orig.sourceModule,
    sourceType: 'REVERSAL',
    sourceId: orig.sourceId ?? undefined,
    lines: mirrored,
    isDemo: opts.isDemo ?? orig.isDemo,
  });
  await tx.journalEntry.update({ where: { id: originalEntryId }, data: { reversedById: reversal.id } });
  return reversal;
}
