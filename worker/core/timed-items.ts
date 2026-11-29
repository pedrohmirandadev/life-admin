// TimedItem: the one shape every module uses for "something with a date".
// Reminders, the agenda and the Apple Calendar feed consume only TimedItems.

import { expand } from './recurrence.ts';
import type { AgendaItem, ModuleName, Settings, TimedItem, TimedKind } from '../../shared/types.ts';
import type { Env } from '../env.ts';

export const timedItemId = (module: ModuleName, entityId: string, kind: TimedKind): string => `${module}:${entityId}:${kind}`;

/**
 * Alert offset for an all-day item: 9:00 local, `daysBefore` days ahead.
 * Offsets are minutes before the item's start (midnight); negative = after start.
 */
export const nineAm = (daysBefore = 0): number => daysBefore * 1440 - 540;

export interface ItemFields {
  module: ModuleName;
  entityId: string;
  kind: TimedKind;
  title: string;
  notes?: string | null;
  allDay?: boolean;
  date: string;
  time?: string | null;
  tz: string;
  recurrence?: string | null;
  alertsMinutesBefore?: number[];
  updatedAt?: string | null;
}

export function makeItem(f: ItemFields): TimedItem {
  return {
    id: timedItemId(f.module, f.entityId, f.kind),
    module: f.module,
    kind: f.kind,
    title: f.title,
    notes: f.notes || null,
    allDay: f.allDay !== false,
    date: f.date,
    time: f.time || null,
    tz: f.tz,
    recurrence: f.recurrence || null,
    alertsMinutesBefore: f.alertsMinutesBefore || [],
    sourceRef: { module: f.module, entityId: f.entityId },
    updatedAt: f.updatedAt || null,
  };
}

/** Expand series into dated occurrences within [from, to]; sorted, deduped by id. */
export function expandItems(items: TimedItem[], from: string, to: string): AgendaItem[] {
  const out = new Map<string, AgendaItem>();
  for (const item of items) {
    if (item.recurrence) {
      let dates: string[] = [];
      try { dates = expand(item.recurrence, item.date, from, to); } catch { dates = []; }
      for (const date of dates) {
        const id = `${item.id}:${date}`;
        out.set(id, { ...item, id, seriesId: item.id, date });
      }
    } else if (item.date >= from && item.date <= to) {
      out.set(item.id, { ...item, seriesId: item.id });
    }
  }
  return [...out.values()].sort((a, b) =>
    a.date.localeCompare(b.date) || (a.time || '').localeCompare(b.time || '') || a.title.localeCompare(b.title));
}

export interface TimedItemProvider {
  module: ModuleName;
  listTimedItems(env: Env, settings: Settings): Promise<TimedItem[]>;
}

/** Collect series-level items from every module's provider. */
export async function collectItems(providers: TimedItemProvider[], env: Env, settings: Settings): Promise<TimedItem[]> {
  const lists = await Promise.all(providers.map((p) => p.listTimedItems(env, settings)));
  const seen = new Map<string, TimedItem>();
  for (const item of lists.flat()) seen.set(item.id, item);
  return [...seen.values()];
}
