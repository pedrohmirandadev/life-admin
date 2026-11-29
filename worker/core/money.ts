// Money is always an integer number of minor units (centavos/cents) + an ISO 4217 code.
// Floats appear only inside rate math and are rounded back to whole minor units at once.

export const CURRENCY_RE = /^[A-Z]{3}$/;

export function assertMinor(v: unknown, field = 'amount_minor'): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v)) throw new TypeError(`${field} must be an integer number of minor units`);
  return v;
}

/** Parse a decimal string such as "0.0075" into a number, rejecting junk. */
export function parseRate(s: unknown): number {
  if (typeof s !== 'string' || !/^-?\d+(\.\d+)?$/.test(s)) throw new TypeError('rate must be a decimal string like "0.0075"');
  const n = Number(s);
  if (n < 0 || n > 0.2) throw new RangeError('monthly rate must be between 0 and 0.2');
  return n;
}

export interface DepositInput {
  targetMinor: number;
  startMinor: number;
  monthlyRate: number;
  months: number;
}

/**
 * Monthly deposit (made at the start of each month) needed to reach target.
 * Annuity-due: target = start·(1+r)^n + pmt·((1+r)^n − 1)/r·(1+r). Rounded UP to the cent.
 */
export function requiredMonthlyDeposit({ targetMinor, startMinor, monthlyRate, months }: DepositInput): number {
  if (months <= 0) return 0;
  const r = monthlyRate;
  const growth = Math.pow(1 + r, months);
  const remaining = targetMinor - startMinor * growth;
  if (remaining <= 0) return 0;
  const factor = r === 0 ? months : ((growth - 1) / r) * (1 + r);
  return Math.ceil(remaining / factor - 1e-9);
}

/** Split a total into n parts that sum exactly (largest-remainder; extra cents go first). */
export function splitEven(totalMinor: number, parts: number): number[] {
  assertMinor(totalMinor, 'total');
  if (!Number.isInteger(parts) || parts < 1) throw new RangeError('parts must be >= 1');
  const sign = totalMinor < 0 ? -1 : 1;
  const abs = Math.abs(totalMinor);
  const base = Math.floor(abs / parts), extra = abs % parts;
  return Array.from({ length: parts }, (_, i) => sign * (base + (i < extra ? 1 : 0)));
}
