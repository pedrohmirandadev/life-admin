// Custom reminders + the agenda that merges every module's TimedItems.

import { json, readJson, str, int, bool, oneOf, badRequest, notFound, type Body } from '../core/http.ts';
import { all, first, run, changes, newId, nowIso } from '../core/db.ts';
import { isValidDate, todayIn, addDays } from '../core/dates.ts';
import { parseRRule, monthlyOnDay, yearlyOn } from '../core/recurrence.ts';
import { makeItem, expandItems, collectItems, nineAm, type TimedItemProvider } from '../core/timed-items.ts';
import type { Router } from '../core/router.ts';
import type { Reminder } from '../../shared/types.ts';

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const REPEATS = ['none', 'daily', 'weekly', 'monthly', 'yearly'] as const;
type Repeat = typeof REPEATS[number];

function buildRule(repeat: Repeat, date: string): string | null {
  const [, m, d] = date.split('-').map(Number) as [number, number, number];
  switch (repeat) {
    case 'none': return null;
    case 'daily': return 'FREQ=DAILY';
    case 'weekly': return 'FREQ=WEEKLY';
    case 'monthly': return monthlyOnDay(d);
    case 'yearly': return yearlyOn(m, d);
  }
}

type ReminderFields = Pick<Reminder, 'title' | 'all_day' | 'date' | 'time' | 'rrule' | 'alerts' | 'notes' | 'status'>;

function parseReminder(b: Body, base?: Reminder): ReminderFields {
  const r: ReminderFields = {
    title: base?.title ?? '', all_day: 1, date: base?.date ?? '', time: base?.time ?? null,
    rrule: base?.rrule ?? null, alerts: base?.alerts ?? '', notes: base?.notes ?? null, status: base?.status ?? 'active',
  };
  if ('title' in b || !base) r.title = str(b, 'title', { max: 140 });
  if ('date' in b || !base) {
    r.date = str(b, 'date', { max: 10 });
    if (!isValidDate(r.date)) throw badRequest('date must be YYYY-MM-DD');
  }
  if ('time' in b) {
    r.time = str(b, 'time', { required: false, max: 5 });
    if (r.time && !TIME_RE.test(r.time)) throw badRequest('time must be HH:MM');
  }
  r.all_day = r.time ? 0 : 1;
  if ('repeat' in b) r.rrule = buildRule(oneOf(b, 'repeat', REPEATS), r.date);
  if (r.rrule) {
    try { parseRRule(r.rrule); } catch (e) { throw badRequest((e as Error).message); }
  }
  if ('alert_days_before' in b) {
    const days = int(b, 'alert_days_before', { required: false, min: 0, max: 60 });
    r.alerts = JSON.stringify(days === null ? [] : [r.all_day ? nineAm(days) : days * 1440]);
  }
  if (!r.alerts) r.alerts = JSON.stringify([r.all_day ? nineAm(0) : 0]);
  if ('notes' in b) r.notes = str(b, 'notes', { required: false, max: 1000 });
  if ('done' in b) r.status = bool(b, 'done') ? 'done' : 'active';
  return r;
}

export function register(router: Router, providers: TimedItemProvider[]): void {
  router.get('/api/reminders', async ({ env }) =>
    json({ reminders: await all<Reminder>(env, "SELECT * FROM reminders ORDER BY status = 'active' DESC, date, time") }));

  router.post('/api/reminders', async ({ request, env }) => {
    const r = parseReminder(await readJson(request));
    const id = newId(), now = nowIso();
    await run(env,
      `INSERT INTO reminders (id, title, all_day, date, time, rrule, alerts, notes, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
      id, r.title, r.all_day, r.date, r.time, r.rrule, r.alerts, r.notes, now, now);
    return json({ reminder: await first<Reminder>(env, 'SELECT * FROM reminders WHERE id = ?', id) }, 201);
  });

  router.put('/api/reminders/:id', async ({ request, env, params }) => {
    const existing = await first<Reminder>(env, 'SELECT * FROM reminders WHERE id = ?', params.id);
    if (!existing) throw notFound('Reminder not found');
    const r = parseReminder(await readJson(request), existing);
    await run(env,
      `UPDATE reminders SET title = ?, all_day = ?, date = ?, time = ?, rrule = ?, alerts = ?, notes = ?, status = ?, updated_at = ? WHERE id = ?`,
      r.title, r.all_day, r.date, r.time, r.rrule, r.alerts, r.notes, r.status, nowIso(), existing.id);
    return json({ reminder: await first<Reminder>(env, 'SELECT * FROM reminders WHERE id = ?', existing.id) });
  });

  router.delete('/api/reminders/:id', async ({ env, params }) => {
    if (!changes(await run(env, 'DELETE FROM reminders WHERE id = ?', params.id))) throw notFound('Reminder not found');
    return json({ ok: true });
  });

  router.get('/api/agenda', async ({ env, url, settings }) => {
    const days = Math.min(Math.max(Number(url.searchParams.get('days')) || 60, 1), 400);
    const from = url.searchParams.get('from') || todayIn(settings.timezone);
    if (!isValidDate(from)) throw badRequest('from must be YYYY-MM-DD');
    const to = addDays(from, days - 1);
    const items = await collectItems(providers, env, settings);
    return json({ from, to, items: expandItems(items, from, to) });
  });
}

export const provider: TimedItemProvider = {
  module: 'reminders',
  async listTimedItems(env, settings) {
    const rows = await all<Reminder>(env, "SELECT * FROM reminders WHERE status = 'active'");
    return rows.map((r) => makeItem({
      module: 'reminders', entityId: r.id, kind: 'custom', title: r.title, notes: r.notes,
      allDay: !!r.all_day, date: r.date, time: r.time, tz: settings.timezone, recurrence: r.rrule,
      alertsMinutesBefore: JSON.parse(r.alerts || '[]') as number[], updatedAt: r.updated_at,
    }));
  },
};
