import { z } from 'zod';
import { b, n } from '@/lib/bigmoney';
import type { Prisma } from '@prisma/client';
import type { db as DB } from '@/lib/db';

// SFG — USD / foreign-exchange support.
// Base (book) currency is ALWAYS MVR. A transaction may be ENTERED in USD;
// it is converted to MVR at a dated rate and the journal keeps the MVR book
// value authoritative, with the original USD amount and the rate carried as
// line-level metadata (JournalLine.currency / fcCents / fxRateBp).
//
// Rate convention: fxRateBp = MVR per 1 USD × 10,000 (15.4210 MVR/USD -> 154210).
// Lookup rule: the latest rate with date <= transaction date.

export const FX_SCALE = 10_000;
export const BASE_CURRENCY = 'MVR';

type Client = Prisma.TransactionClient | typeof DB;

/** exact integer conversion: foreign cents -> MVR book cents (round half up) */
export function fxToBase(fcCents: number | bigint, rateBp: number): bigint {
  if (rateBp <= 0) throw new Error('FX rate must be positive.');
  return (b(fcCents) * BigInt(Math.round(rateBp)) + BigInt(FX_SCALE / 2)) / BigInt(FX_SCALE);
}

/** foreign cents -> MVR book cents as a JS number (safe range enforced by n()) */
export function fxToBaseNum(fcCents: number | bigint, rateBp: number): number {
  return n(fxToBase(fcCents, rateBp));
}

/** MVR book cents -> foreign cents (display/estimate; inverse conversion) */
export function baseToFx(baseCents: number | bigint, rateBp: number): bigint {
  if (rateBp <= 0) throw new Error('FX rate must be positive.');
  return (b(baseCents) * BigInt(FX_SCALE) + BigInt(Math.round(rateBp) / 2)) / BigInt(Math.round(rateBp));
}

/** latest rate with date <= given date; null when none exists yet */
export async function rateOn(client: Client, date: Date): Promise<number | null> {
  const row = await client.exchangeRate.findFirst({ where: { date: { lte: date } }, orderBy: { date: 'desc' } });
  return row ? row.rateBp : null;
}

/** most recent rate regardless of date (used for live revaluation) */
export async function currentRate(client: Client): Promise<number | null> {
  const row = await client.exchangeRate.findFirst({ orderBy: { date: 'desc' } });
  return row ? row.rateBp : null;
}

export class FxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FxError';
  }
}

/**
 * Resolve the rate to use for a USD entry:
 * an explicit rate in the payload wins; otherwise the latest dated rate on or
 * before the entry date; otherwise a clear, actionable error.
 */
export async function resolveRate(
  client: Client,
  date: Date,
  currency: string,
  provided?: number | null
): Promise<{ currency: 'MVR' } | { currency: 'USD'; rateBp: number }> {
  if (currency === 'MVR') return { currency: 'MVR' };
  if (currency !== 'USD') throw new FxError(`Unsupported currency "${currency}". Only MVR and USD are available.`);
  if (provided && provided > 0) return { currency: 'USD', rateBp: Math.round(provided) };
  const rate = await rateOn(client, date);
  if (!rate) {
    throw new FxError(
      'No USD exchange rate is recorded on or before this date. Add one in Settings → Exchange rates, or enter the rate on the form.'
    );
  }
  return { currency: 'USD', rateBp: rate };
}

// ---------- zod schema fragments shared by entry types ----------

export const currencySchema = z
  .enum(['MVR', 'USD'])
  .default('MVR');

export const fxRateSchema = z
  .number()
  .int()
  .positive('Enter the USD rate (MVR per 1 USD).')
  .optional()
  .nullable();

/** UI-friendly rate parsing: "15.42" -> 154200 (bp) */
export function parseRateToBp(input: string | number): number | null {
  const v = typeof input === 'number' ? input : parseFloat(String(input).replace(/[,\s]/g, ''));
  if (!isFinite(v) || v <= 0) return null;
  return Math.round(v * FX_SCALE);
}

export function fmtBpRate(rateBp: number): string {
  return (rateBp / FX_SCALE).toFixed(4);
}

/**
 * Given a payload amount entered in the chosen currency, return both the
 * foreign amount and the MVR book value. For MVR entries fc is null.
 */
export function amountToBase(
  amountCents: number,
  fx: { currency: 'MVR' } | { currency: 'USD'; rateBp: number }
): { currency: 'MVR' | 'USD'; fcCents: number | null; baseCents: number } {
  if (fx.currency === 'MVR') return { currency: 'MVR', fcCents: null, baseCents: amountCents };
  return { currency: 'USD', fcCents: amountCents, baseCents: fxToBaseNum(amountCents, fx.rateBp) };
}
