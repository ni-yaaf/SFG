import type { Transaction } from '@prisma/client';

// SFG — the production duplicate-transaction detector. One shared rule used
// by the transactions API (list flagging + CSV import dedup) AND by the
// accounting self-test, so the test exercises the real code path.
// Rule: same type + amount + description within 7 days of a POSTED row.

export const DUPLICATE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export type DuplicateCandidate = Pick<
  Transaction,
  'id' | 'ref' | 'type' | 'amountCents' | 'description' | 'date'
>;

export function isDuplicateOf(a: DuplicateCandidate, b: DuplicateCandidate): boolean {
  return (
    a.id !== b.id &&
    a.type === b.type &&
    a.amountCents === b.amountCents &&
    a.description === b.description &&
    Math.abs(a.date.getTime() - b.date.getTime()) <= DUPLICATE_WINDOW_MS
  );
}

export function findDuplicate(
  candidates: DuplicateCandidate[],
  t: DuplicateCandidate
): DuplicateCandidate | undefined {
  return candidates.find((c) => isDuplicateOf(c, t));
}
