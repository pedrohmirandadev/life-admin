// Pure helpers for the "Start from templates" checklist (no React, so tests can import them).
import type { UpkeepTemplate } from '../../shared/types.ts';

/** Templates whose date is a real expiry/due date the user must supply. */
export const templateNeedsDate = (t: UpkeepTemplate): boolean =>
  t.is_renewal === 1 || t.schedule === 'once' || (t.schedule === 'fixed' && !t.fixed_month);

/** Ticked by default only when nothing more is needed from the user. */
export const templateDefaultChecked = (t: UpkeepTemplate): boolean => !templateNeedsDate(t);

/** `title` is the translated template title; `t` the client translate function. */
export function templateDateLabel(tpl: UpkeepTemplate, title: string, t: (key: string, vars?: Record<string, string | number>) => string): string {
  if (tpl.is_renewal === 1) return t('upkeep.tpl.date_renewal', { title });
  if (tpl.schedule === 'after_done') return t('upkeep.tpl.date_last', { title });
  return t(templateNeedsDate(tpl) ? 'upkeep.tpl.date_required' : 'upkeep.tpl.date_optional', { title });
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
