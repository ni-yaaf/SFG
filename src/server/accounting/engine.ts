import type { Prisma } from '@prisma/client';

// SFG — double-entry engine. Invariants enforced here and nowhere bypassed:
//  1. Every posted journal entry has sum(debits) === sum(credits) (integer cents).
//  2. Every line carries exactly one non-zero side.
//  3. Total of an entry must be > 0.
//  4. Journal entries are immutable once posted — corrections are mirrored
//     reversing entries linked to the original.
// Balances/reports are ALWAYS derived from posted JournalLines. Nothing else
// stores authoritative balances.

type Client = Prisma.TransactionClient;

export interface LineSpec {
  accountId: string;
  debit?: number; // cents
  credit?: number; // cents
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
    await tx.journalLine.create({
      data: {
        entryId: entry.id,
        accountId: l.accountId,
        debitCents: l.debit ?? 0,
        creditCents: l.credit ?? 0,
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
    debit: l.creditCents, // swap sides
    credit: l.debitCents,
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
