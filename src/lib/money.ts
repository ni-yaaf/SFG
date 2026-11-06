// SFG — money & unit formatting. All internal values are integer CENTS / GRAMS.
// Base currency: MVR (Maldivian Rufiyaa).

export const CURRENCY = 'MVR';

/** integer cents -> "MVR 12,500.50" */
export function fmtMVR(cents: number, opts?: { symbol?: boolean; sign?: boolean }): string {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  const s =
    (opts?.symbol === false ? '' : 'MVR ') +
    whole.toLocaleString('en-US') +
    '.' +
    String(frac).padStart(2, '0');
  if (neg) return '-' + s;
  if (opts?.sign && cents > 0) return '+' + s;
  return s;
}

/** compact chart label: 12500.50 -> "12.5k" */
export function fmtMVRShort(cents: number): string {
  const abs = Math.abs(cents);
  if (abs >= 100_000_00) return (cents / 100_000_00).toFixed(1) + 'M';
  if (abs >= 1_000_00) return (cents / 1_000_00).toFixed(1) + 'k';
  return (cents / 100).toFixed(0);
}

/** user string -> cents. Accepts "1,234.50", "1234.5", "MVR 50". Returns null if invalid. */
export function parseMoneyToCents(input: string | number): number | null {
  if (typeof input === 'number') {
    if (!isFinite(input)) return null;
    return Math.round(input * 100);
  }
  const cleaned = input.replace(/[MVR\s,]/gi, '');
  if (!/^-?\d*(\.\d*)?$/.test(cleaned) || cleaned === '' || cleaned === '-') return null;
  const v = parseFloat(cleaned);
  if (!isFinite(v)) return null;
  return Math.round(v * 100);
}

/** integer grams -> "123.50 kg" */
export function fmtKg(grams: number): string {
  return (grams / 1000).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' kg';
}

export function fmtKgShort(grams: number): string {
  return (grams / 1000).toFixed(0) + 'kg';
}

/** user string -> grams */
export function parseKgToGrams(input: string | number): number | null {
  if (typeof input === 'number') {
    if (!isFinite(input) || input < 0) return null;
    return Math.round(input * 1000);
  }
  const cleaned = input.replace(/[kg\s,]/gi, '');
  if (!/^\d*(\.\d*)?$/.test(cleaned) || cleaned === '') return null;
  const v = parseFloat(cleaned);
  if (!isFinite(v) || v < 0) return null;
  return Math.round(v * 1000);
}

/** basis points -> "10.5%" */
export function fmtBp(bp: number): string {
  return (bp / 100).toFixed(2).replace(/\.00$/, '') + '%';
}

export function parsePctToBp(input: string | number): number | null {
  const v = typeof input === 'number' ? input : parseFloat(String(input).replace('%', ''));
  if (!isFinite(v) || v < 0) return null;
  return Math.round(v * 100);
}

/** per-kg price in cents -> "MVR 85.00/kg" */
export function fmtPerKg(centsPerKg: number): string {
  return fmtMVR(centsPerKg) + '/kg';
}

export function pct(a: number, b: number): number | null {
  if (!b) return null;
  return (a / b) * 100;
}
