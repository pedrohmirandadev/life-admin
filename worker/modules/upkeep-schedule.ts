// Pure schedule logic for upkeep items: advancing due dates, status, privacy-safe titles, validation.

import { addDays, addMonthsClamp, isValidDate } from '../core/dates.ts';
import { expand, parseRRule } from '../core/recurrence.ts';
import { tr } from '../core/i18n.ts';
import type { DueStatus, HealthKind, ISODate, Settings, UpkeepArea, UpkeepItem, UpkeepSchedule } from '../../shared/types.ts';

/** Within this many km of the limit an item counts as "due soon". */
export const KM_SOON = 500;

export function advanceAfterDone(
  item: Pick<UpkeepItem, 'interval_months' | 'interval_km'>,
  doneOn: ISODate,
  odometerKm: number | null,
): { next_due_date: ISODate | null; next_due_km: number | null } {
  return {
    next_due_date: item.interval_months ? addMonthsClamp(doneOn, item.interval_months) : null,
    next_due_km: item.interval_km && odometerKm !== null ? odometerKm + item.interval_km : null,
  };
}

/** The first occurrence of `rrule` strictly after `currentDue`. Throws on a bad rule or when none exists. */
export function advanceFixed(rrule: string, currentDue: ISODate): ISODate {
  const from = addDays(currentDue, 1);
  const to = addMonthsClamp(currentDue, 12 * 11);
  const next = expand(rrule, currentDue, from, to)[0];
  if (!next) throw new Error('The repeat rule has no later date');
  return next;
}

export function dueStatus(
  item: Pick<UpkeepItem, 'next_due_date' | 'next_due_km' | 'lead_days'>,
  today: ISODate,
  odometerKm: number | null,
): DueStatus {
  const { next_due_date: date, next_due_km: km } = item;
  if ((date && date < today) || (km !== null && odometerKm !== null && odometerKm >= km)) return 'overdue';
  if ((date && date <= addDays(today, item.lead_days)) || (km !== null && odometerKm !== null && odometerKm >= km - KM_SOON)) return 'due_soon';
  return 'ok';
}

export const GENERIC_HEALTH_TITLES: Record<HealthKind | 'none', string> = {
  appointment: 'Health appointment',
  checkup: 'Health appointment',
  vaccine: 'Vaccine due',
  prescription: 'Prescription renewal',
  exam: 'Health exam',
  other: 'Health reminder',
  none: 'Health reminder',
};

/**
 * Title for calendar / push. Health items are generic unless the user opted in; the real title is never the fallback.
 * A pet's items say "Pet care" when private; with details: "<pet>: <title>" for pets, "<title> — <person>" for people.
 */
export function timedTitle(
  item: Pick<UpkeepItem, 'area' | 'title' | 'health_kind' | 'show_details'>,
  owner: { name: string; kind: 'person' | 'pet' } | null,
  settings: Pick<Settings, 'uiLanguage'>,
): string {
  if (item.area === 'health' && !item.show_details) {
    return tr(settings, owner?.kind === 'pet' ? 'upkeep.generic.pet' : `upkeep.generic.${item.health_kind ?? 'none'}`);
  }
  if (item.show_details && owner) return owner.kind === 'pet' ? `${owner.name}: ${item.title}` : `${item.title} — ${owner.name}`;
  return item.title;
}

export interface ItemFields {
  area: UpkeepArea;
  schedule: UpkeepSchedule;
  interval_months: number | null;
  interval_km: number | null;
  fixed_rrule: string | null;
  next_due_date: ISODate | null;
  person_id: string | null;
  asset_id: string | null;
  /** Kind of the linked asset, when there is one. */
  asset_kind: 'home' | 'vehicle' | null;
  health_kind: HealthKind | null;
  lead_days: number;
}

const isPosInt = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 1;

/** An error message for the user, or null when the combination is fine. */
export function validateItem(f: ItemFields): string | null {
  if (!Number.isInteger(f.lead_days) || f.lead_days < 0 || f.lead_days > 90) return 'Lead days must be between 0 and 90';
  if (f.interval_months !== null && !isPosInt(f.interval_months)) return 'Interval in months must be a whole number of at least 1';
  if (f.interval_km !== null && !isPosInt(f.interval_km)) return 'Interval in km must be a whole number of at least 1';
  if (f.next_due_date !== null && !isValidDate(f.next_due_date)) return 'Due date must be YYYY-MM-DD';
  if (f.interval_km !== null && f.asset_kind !== 'vehicle') return 'Kilometre intervals only apply to a vehicle';
  if (f.area !== 'health' && (f.person_id || f.health_kind)) return 'Only health items can have a person or a health type';
  if (f.area === 'health' && f.asset_id) return 'Health items are not linked to a vehicle or home';
  if (f.schedule === 'after_done' && f.interval_months === null && f.interval_km === null) return 'Set an interval in months or km';
  if (f.schedule === 'fixed') {
    if (!f.fixed_rrule) return 'Fixed items need a repeat rule';
    try { parseRRule(f.fixed_rrule); } catch { return 'The repeat rule is not valid'; }
    if (!f.next_due_date) return 'Fixed items need a due date';
  }
  if (f.schedule === 'once' && !f.next_due_date) return 'One-off items need a due date';
  return null;
}
