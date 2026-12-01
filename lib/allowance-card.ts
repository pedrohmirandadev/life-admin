// What the Home allowance card shows (v4.1), as a pure function of GET /api/review/allowance.
import type { Allowance, Minor } from '../shared/types.ts';

export type AllowanceCardView =
  /** No income configured: prompt to set it in Settings. */
  | { kind: 'no_income' }
  /** Bills and goal deposits exceed the income: R$ 0 left and "plan doesn't fit" (never a negative allowance). */
  | { kind: 'over_committed'; left_minor: 0; gap_minor: Minor }
  /** "R$ 420 left this week" + "of R$ 650". */
  | { kind: 'left'; left_minor: Minor; of_minor: Minor }
  /** Spent more than the week allowed: "R$ 80 over this week" + "of R$ 650". */
  | { kind: 'over'; over_minor: Minor; of_minor: Minor };

export function allowanceCard(a: Allowance): AllowanceCardView {
  if (a.status === 'no_income' || a.left_minor === null || a.available_minor === null) return { kind: 'no_income' };
  if (a.status === 'over_committed') return { kind: 'over_committed', left_minor: 0, gap_minor: a.gap_minor };
  const of = Math.max(0, a.available_minor);
  if (a.left_minor < 0) return { kind: 'over', over_minor: -a.left_minor, of_minor: of };
  return { kind: 'left', left_minor: a.left_minor, of_minor: of };
}
