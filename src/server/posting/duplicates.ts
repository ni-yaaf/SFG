// SFG — the production duplicate-transaction detector. One shared rule used
// by the transactions API (list flagging + CSV import dedup) AND by the
// accounting self-test, so the test exercises the real code path.
// Rule: same type + amount + description within 7 days of a POSTED row.
// amountCents is a plain JS number (callers convert from the 64-bit column
// with n() — comparing bigint === number would always be false).

export const DUPLICATE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export type DuplicateCandidate = {
  id: string;
  ref: string;
  type: string;
  amountCents: number;
  description: string;
  date: Date;
};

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
