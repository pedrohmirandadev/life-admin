// Single-payment matching: which transaction paid which bill occurrence. Pure; integer maths only.
// A paid bill is already "committed", so its payment must not also count as spending. Only the ONE transaction
// that fits an occurrence is excluded; other purchases from the same payee (Uber One + rides) still count.

import { addDays } from '../core/dates.ts';
import { normalizePayee } from '../core/text.ts';
import { hasWords, billPattern } from './finance-insights.ts';
import { billSpec } from './finance-data.ts';
import { occurrencesBetween } from './finance-recurring.ts';
import type { Bill, ISODate, Minor } from '../../shared/types.ts';

export interface MatchTx { id: string; date: ISODate; amount_minor: Minor; payee: string | null }
export interface UnmatchedBill { id: string; payee: string; due: ISODate }

/** Days a payment may be early/late around its due date. */
export const matchSpan = (b: Pick<Bill, 'interval_months'>): number => (b.interval_months === 12 ? 30 : 12);

/** |amount| within ±25% of the bill amount: 0.75·b ≤ |a| ≤ 1.25·b, in integers. */
export const amountFits = (amountMinor: Minor, billMinor: Minor): boolean => {
  const a = Math.abs(amountMinor);
  return 4 * a >= 3 * billMinor && 4 * a <= 5 * billMinor;
};

const dayNumber = (iso: string): number => {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  return Math.round(Date.UTC(y, m - 1, d) / 86_400_000);
};

/**
 * For each active, non-income bill occurrence that can touch [from, to] (due within its window of the range), pick at
 * most one transaction. `matched` = transaction ids used; `unmatched` = occurrences due inside [from, to] with no
 * payment found. A transaction is never matched twice: candidate pairs are taken nearest date first, then nearest amount.
 */
export function matchBillPayments(bills: Bill[], txs: MatchTx[], from: ISODate, to: ISODate): { matched: Set<string>; unmatched: UnmatchedBill[] } {
  interface Occ { bill: Bill; due: ISODate; key: number }
  const occs: Occ[] = [];
  for (const b of bills) {
    if (b.kind === 'income' || !b.active) continue;
    const span = matchSpan(b);
    for (const due of occurrencesBetween(billSpec(b), addDays(from, -span), addDays(to, span))) occs.push({ bill: b, due, key: occs.length });
  }
  // Index the transactions once: day number, normalised payee and |amount|, sorted by day for window lookups.
  const idx = txs.map((t, i) => ({ i, day: dayNumber(t.date), norm: normalizePayee(t.payee), a: Math.abs(t.amount_minor) })).sort((x, y) => x.day - y.day);
  const lower = (v: number): number => {
    let lo = 0, hi = idx.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (idx[mid]!.day < v) lo = mid + 1; else hi = mid; }
    return lo;
  };
  const pairs: { occ: number; tx: number; dd: number; da: number }[] = [];
  for (const o of occs) {
    const pattern = billPattern(o.bill);
    if (!pattern) continue;
    const span = matchSpan(o.bill), due = dayNumber(o.due), amount = o.bill.amount_minor;
    for (let k = lower(due - span); k < idx.length && idx[k]!.day <= due + span; k++) {
      const x = idx[k]!;
      if (4 * x.a < 3 * amount || 4 * x.a > 5 * amount || !hasWords(x.norm, pattern)) continue; // cheap checks first
      pairs.push({ occ: o.key, tx: x.i, dd: Math.abs(x.day - due), da: Math.abs(x.a - amount) });
    }
  }
  pairs.sort((a, b) => a.dd - b.dd || a.da - b.da || a.occ - b.occ || a.tx - b.tx);
  const usedOcc = new Set<number>();
  const matched = new Set<string>();
  for (const p of pairs) {
    const t = txs[p.tx]!;
    if (usedOcc.has(p.occ) || matched.has(t.id)) continue;
    usedOcc.add(p.occ);
    matched.add(t.id);
  }
  const unmatched = occs
    .filter((o) => o.due >= from && o.due <= to && !usedOcc.has(o.key))
    .map((o) => ({ id: o.bill.id, payee: o.bill.payee, due: o.due }))
    .sort((a, b) => a.due.localeCompare(b.due) || a.payee.localeCompare(b.payee));
  return { matched, unmatched };
}
