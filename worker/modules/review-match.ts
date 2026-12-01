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
  const normPayee = new Map<string, string>();
  const norm = (t: MatchTx): string => {
    let n = normPayee.get(t.id);
    if (n === undefined) { n = normalizePayee(t.payee); normPayee.set(t.id, n); }
    return n;
  };
  const pairs: { occ: number; tx: number; dd: number; da: number }[] = [];
  for (const o of occs) {
    const pattern = billPattern(o.bill);
    if (!pattern) continue;
    const span = matchSpan(o.bill);
    const due = dayNumber(o.due);
    txs.forEach((t, i) => {
      const dd = Math.abs(dayNumber(t.date) - due);
      if (dd > span || !amountFits(t.amount_minor, o.bill.amount_minor) || !hasWords(norm(t), pattern)) return;
      pairs.push({ occ: o.key, tx: i, dd, da: Math.abs(Math.abs(t.amount_minor) - o.bill.amount_minor) });
    });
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
