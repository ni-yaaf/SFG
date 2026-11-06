// SFG — date & period helpers. Fiscal year: January–December (locked).

export const FY_START_MONTH = 1;

export function startOfDay(d: Date | string): Date {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

export function endOfDay(d: Date | string): Date {
  const x = new Date(d);
  x.setHours(23, 59, 59, 999);
  return x;
}

export function toISODate(d: Date | string): string {
  const x = new Date(d);
  return x.toISOString().slice(0, 10);
}

export function fmtDate(d: Date | string): string {
  return new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function fmtDateTime(d: Date | string): string {
  return new Date(d).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** fiscal year containing the given date (Jan-Dec => calendar year) */
export function fiscalYear(d: Date | string = new Date()): number {
  return new Date(d).getFullYear();
}

export function fyRange(year: number): { from: Date; to: Date } {
  return { from: new Date(year, FY_START_MONTH - 1, 1), to: new Date(year + 1, FY_START_MONTH - 1, 0, 23, 59, 59, 999) };
}

export function monthKey(d: Date | string): string {
  const x = new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}`;
}

export function monthRange(key: string): { from: Date; to: Date } {
  const [y, m] = key.split('-').map(Number);
  return { from: new Date(y, m - 1, 1), to: new Date(y, m, 0, 23, 59, 59, 999) };
}

export function monthsBetween(a: Date, b: Date): string[] {
  const out: string[] = [];
  let x = new Date(a.getFullYear(), a.getMonth(), 1);
  const end = new Date(b.getFullYear(), b.getMonth(), 1);
  while (x <= end) {
    out.push(monthKey(x));
    x = new Date(x.getFullYear(), x.getMonth() + 1, 1);
  }
  return out;
}

export function addMonths(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth() + n, d.getDate());
}

export function monthName(key: string): string {
  const [y, m] = key.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleString('en-GB', { month: 'short' });
}

export function daysBetween(a: Date, b: Date): number {
  return Math.floor((startOfDay(b).getTime() - startOfDay(a).getTime()) / 86400000);
}

export function periodPresets(): { id: string; label: string }[] {
  const now = new Date();
  const y = now.getFullYear();
  return [
    { id: 'this-month', label: 'This month' },
    { id: 'last-month', label: 'Last month' },
    { id: 'this-quarter', label: 'This quarter' },
    { id: 'this-year', label: `FY ${y}` },
    { id: 'last-year', label: `FY ${y - 1}` },
    { id: 'all', label: 'All time' },
  ];
}

export function resolvePreset(id: string, ref: Date = new Date()): { from: Date; to: Date; label: string } | null {
  const y = ref.getFullYear();
  const m = ref.getMonth();
  switch (id) {
    case 'this-month':
      return { from: new Date(y, m, 1), to: endOfDay(new Date(y, m + 1, 0)), label: 'This month' };
    case 'last-month':
      return { from: new Date(y, m - 1, 1), to: endOfDay(new Date(y, m, 0)), label: 'Last month' };
    case 'this-quarter': {
      const q = Math.floor(m / 3);
      return { from: new Date(y, q * 3, 1), to: endOfDay(new Date(y, q * 3 + 3, 0)), label: 'This quarter' };
    }
    case 'this-year':
      return { ...fyRange(y), label: `FY ${y}` };
    case 'last-year':
      return { ...fyRange(y - 1), label: `FY ${y - 1}` };
    case 'all':
      return { from: new Date(2000, 0, 1), to: endOfDay(new Date(2100, 11, 31)), label: 'All time' };
    default:
      return null;
  }
}
