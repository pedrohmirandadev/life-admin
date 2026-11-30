// Pure helpers for the "Start from templates" checklist (no React, so tests can import them).
import type { UpkeepTemplate } from '../../shared/types.ts';

/** Templates whose date is a real expiry/due date the user must supply. */
export const templateNeedsDate = (t: UpkeepTemplate): boolean =>
  t.is_renewal === 1 || t.schedule === 'once' || (t.schedule === 'fixed' && !t.fixed_month);

/** Ticked by default only when nothing more is needed from the user. */
export const templateDefaultChecked = (t: UpkeepTemplate): boolean => !templateNeedsDate(t);

export function templateDateLabel(t: UpkeepTemplate): string {
  if (t.is_renewal === 1) return `${t.title}: expiry / renewal date (required)`;
  if (t.schedule === 'after_done') return `${t.title}: last done (optional)`;
  return `${t.title}: due date (${templateNeedsDate(t) ? 'required' : 'optional'})`;
}

/** Checklist state to the `items` array of POST /api/upkeep/templates/apply. */
export function templateApplyItems(
  list: UpkeepTemplate[],
  checked: Record<string, boolean>,
  dates: Record<string, string>,
): { key: string; last_done_on?: string; due_date?: string }[] {
  return list.filter((t) => checked[t.key]).map((t) => {
    const d = (dates[t.key] ?? '').trim();
    if (!d) return { key: t.key };
    return t.schedule === 'after_done' && t.is_renewal !== 1 ? { key: t.key, last_done_on: d } : { key: t.key, due_date: d };
  });
}
