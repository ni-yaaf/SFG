// SFG — 64-bit money boundary helpers.
// Money columns are BigInt (SQLite INTEGER / int64). Prisma accepts plain JS
// numbers on writes (inputs are typed `bigint | number`), but every read
// returns a JS bigint — and JS refuses to mix bigint with number in
// arithmetic. So: values coming OUT of the database pass through n() before
// any sum, comparison or serialization; b() exists for explicit writes and
// exact FX math. All real-world figures sit far inside Number's safe
// integer range (±9.0e15 cents = ±MVR 90 trillion), so n() is lossless in
// practice; a value beyond it would mean corrupted data, and we fail loudly
// instead of rounding silently.

export function n(v: number | bigint | null | undefined): number {
  if (v === null || v === undefined) return 0;
  if (typeof v === 'number') return v;
  const num = Number(v);
  if (!Number.isSafeInteger(num)) {
    throw new Error(`Money value ${v} exceeds the safe integer range — refusing a lossy conversion.`);
  }
  return num;
}

export function b(v: number | bigint): bigint {
  return typeof v === 'bigint' ? v : BigInt(Math.round(v));
}

/** true when the value came back from a BigInt column as a bigint */
export function isBig(v: unknown): v is bigint {
  return typeof v === 'bigint';
}

// JSON transport: API responses must be serializable. bigint -> number when
// safe (always, in practice for this app), string otherwise. Registered once
// here; every server module already imports db.ts which imports this file.
(BigInt.prototype as unknown as { toJSON?: () => number | string }).toJSON = function (this: bigint) {
  const num = Number(this);
  return Number.isSafeInteger(num) ? num : this.toString();
};
