// People, important dates and gift ideas. Marking an idea "bought" can record the
// expense in finance exactly once (recordExpense is idempotent on linkedRef).

import { json, readJson, str, int, oneOf, bool, badRequest, notFound, type Body } from '../core/http.ts';
import { all, first, run, changes, newId, nowIso } from '../core/db.ts';
import { daysInMonth, todayIn, addDays, diffDays, parseDate, fmt } from '../core/dates.ts';
import { expand, yearlyOn } from '../core/recurrence.ts';
import { makeItem, nineAm, type TimedItemProvider } from '../core/timed-items.ts';
import { recordExpense } from './finance.ts';
import { tr } from '../core/i18n.ts';
import type { Router } from '../core/router.ts';
import type { Env } from '../env.ts';
import type { GiftIdea, Occasion, OccasionType, Person, PersonWithNext, Settings, TimedItem } from '../../shared/types.ts';

const OCCASION_TYPES: readonly OccasionType[] = ['birthday', 'anniversary', 'holiday', 'custom'];
const IDEA_STATUSES = ['idea', 'bought', 'given'] as const;

type OccasionDate = Pick<Occasion, 'month' | 'day' | 'year'>;

function occasionStart(o: OccasionDate): string {
  const y = o.year && o.day <= daysInMonth(o.year, o.month) ? o.year : 2000; // 2000 is a leap year
  return fmt(y, o.month, Math.min(o.day, daysInMonth(y, o.month)));
}

function occasionTitle(o: Pick<Occasion, 'type' | 'label'>, personName: string, settings: Settings): string {
  if (o.type === 'birthday') return tr(settings, 'gifts.birthday_of', { name: personName });
  if (o.type === 'anniversary') return o.label ? `${o.label} (${personName})` : tr(settings, 'gifts.anniversary_of', { name: personName });
  return `${o.label || tr(settings, 'gifts.occasion')} (${personName})`;
}

const SPECIES_MAX = 30;
/** kind defaults to 'person'; species only survives for pets. */
function parseKind(b: Body, current?: Person): { kind: 'person' | 'pet'; species: string | null } {
  const kind = 'kind' in b && b.kind != null ? oneOf(b, 'kind', ['person', 'pet'] as const) : current?.kind ?? 'person';
  if (kind !== 'pet') return { kind, species: null };
  const species = 'species' in b ? str(b, 'species', { required: false, max: SPECIES_MAX }) : current?.species ?? null;
  return { kind, species };
}

export function nextOccurrence(o: OccasionDate, today: string): string | null {
  return expand(yearlyOn(o.month, o.day), occasionStart(o), today, addDays(today, 366))[0] ?? null;
}

function similar(a: string, b: string): boolean {
  const words = (s: string): Set<string> => new Set(s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2));
  const A = words(a), B = words(b);
  if (!A.size || !B.size) return false;
  let shared = 0;
  for (const w of A) if (B.has(w)) shared++;
  return shared / Math.min(A.size, B.size) >= 0.5;
}

async function getPerson(env: Env, id: string): Promise<Person> {
  const p = await first<Person>(env, 'SELECT * FROM people WHERE id = ?', id);
  if (!p) throw notFound('Person not found');
  return p;
}

function parseOccasion(b: Body): Omit<Occasion, 'id' | 'person_id' | 'updated_at'> {
  const type = oneOf(b, 'type', OCCASION_TYPES);
  const month = int(b, 'month', { min: 1, max: 12 });
  const day = int(b, 'day', { min: 1, max: 31 });
  const year = int(b, 'year', { required: false, min: 1900, max: 2100 });
  if (day > daysInMonth(year || 2000, month)) throw badRequest('That day does not exist in that month');
  return {
    type, month, day, year,
    label: str(b, 'label', { required: type === 'holiday' || type === 'custom', max: 80 }),
    lead_days: int(b, 'lead_days', { required: false, min: 0, max: 90 }) ?? 14,
  };
}

async function peopleWithNext(env: Env, settings: Settings): Promise<PersonWithNext[]> {
  const today = todayIn(settings.timezone);
  const people = await all<Person>(env, 'SELECT * FROM people ORDER BY name COLLATE NOCASE');
  const occasions = await all<Occasion>(env, 'SELECT * FROM occasions');
  const ideas = await all<{ person_id: string; status: string; n: number }>(env,
    'SELECT person_id, status, COUNT(*) AS n FROM gift_ideas GROUP BY person_id, status');
  return people.map((p) => {
    const own = occasions.filter((o) => o.person_id === p.id).map((o) => {
      const next = nextOccurrence(o, today);
      return { ...o, next_date: next, days_until: next ? diffDays(today, next) : null };
    }).sort((a, b) => (a.days_until ?? 9999) - (b.days_until ?? 9999));
    const count = (s: string): number => ideas.find((i) => i.person_id === p.id && i.status === s)?.n ?? 0;
    return { ...p, occasions: own, next: own[0] ?? null, ideas_count: count('idea'), bought_count: count('bought'), given_count: count('given') };
  }).sort((a, b) => (a.next?.days_until ?? 9999) - (b.next?.days_until ?? 9999));
}

export function register(router: Router): void {
  // ---- people (shared with the vault as document owners)
  router.get('/api/people', async ({ env, settings }) => json({ people: await peopleWithNext(env, settings) }));

  router.post('/api/people', async ({ request, env }) => {
    const b = await readJson(request);
    const id = newId(), now = nowIso();
    const { kind, species } = parseKind(b);
    await run(env, 'INSERT INTO people (id, name, relationship, notes, kind, species, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      id, str(b, 'name', { max: 80 }), str(b, 'relationship', { required: false, max: 60 }), str(b, 'notes', { required: false, max: 1000 }), kind, species, now, now);
    return json({ person: await getPerson(env, id) }, 201);
  });

  router.put('/api/people/:id', async ({ request, env, params }) => {
    const p = await getPerson(env, params.id!);
    const b = await readJson(request);
    const { kind, species } = parseKind(b, p);
    await run(env, 'UPDATE people SET name = ?, relationship = ?, notes = ?, kind = ?, species = ?, updated_at = ? WHERE id = ?',
      'name' in b ? str(b, 'name', { max: 80 }) : p.name,
      'relationship' in b ? str(b, 'relationship', { required: false, max: 60 }) : p.relationship,
      'notes' in b ? str(b, 'notes', { required: false, max: 1000 }) : p.notes,
      kind, species, nowIso(), p.id);
    return json({ person: await getPerson(env, p.id) });
  });

  router.delete('/api/people/:id', async ({ env, params }) => {
    const p = await getPerson(env, params.id!);
    await run(env, 'DELETE FROM gift_ideas WHERE person_id = ?', p.id);
    await run(env, 'DELETE FROM occasions WHERE person_id = ?', p.id);
    await run(env, 'UPDATE vault_docs SET owner_person_id = NULL WHERE owner_person_id = ?', p.id);
    await run(env, 'DELETE FROM people WHERE id = ?', p.id);
    return json({ ok: true });
  });

  // ---- occasions
  router.post('/api/people/:id/occasions', async ({ request, env, params }) => {
    const p = await getPerson(env, params.id!);
    const o = parseOccasion(await readJson(request));
    const id = newId(), now = nowIso();
    await run(env,
      `INSERT INTO occasions (id, person_id, type, label, month, day, year, lead_days, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, p.id, o.type, o.label, o.month, o.day, o.year, o.lead_days, now, now);
    return json({ occasion: await first<Occasion>(env, 'SELECT * FROM occasions WHERE id = ?', id) }, 201);
  });

  router.delete('/api/occasions/:id', async ({ env, params }) => {
    if (!changes(await run(env, 'DELETE FROM occasions WHERE id = ?', params.id))) throw notFound('Occasion not found');
    await run(env, 'UPDATE gift_ideas SET occasion_id = NULL WHERE occasion_id = ?', params.id);
    return json({ ok: true });
  });

  // ---- gift ideas
  router.get('/api/gifts/ideas', async ({ env, url }) => {
    const personId = url.searchParams.get('person_id');
    const base = 'SELECT g.*, p.name AS person_name FROM gift_ideas g JOIN people p ON p.id = g.person_id';
    const rows = personId
      ? await all<GiftIdea>(env, `${base} WHERE g.person_id = ? ORDER BY g.status, g.created_at DESC`, personId)
      : await all<GiftIdea>(env, `${base} ORDER BY g.status, g.created_at DESC`);
    return json({ ideas: rows });
  });

  /** Quick capture: { text: "Ana: blue scarf" } or { person_id, text }. */
  router.post('/api/gifts/ideas', async ({ request, env, settings }) => {
    const b = await readJson(request);
    let personId = str(b, 'person_id', { required: false, max: 64 });
    let text = str(b, 'text', { max: 300 });
    if (!personId) {
      const m = /^([^:]{1,80}):\s*(.+)$/s.exec(text);
      if (!m) throw badRequest('Write it as "Name: idea", or pick a person');
      const name = m[1]!.trim();
      text = m[2]!.trim();
      const matches = await all<{ id: string; name: string }>(env,
        'SELECT id, name FROM people WHERE lower(name) = lower(?) OR lower(name) LIKE lower(?) ORDER BY length(name)', name, `${name} %`);
      if (matches.length === 1) personId = matches[0]!.id;
      else if (matches.length > 1) return json({ needs_choice: true, name, candidates: matches }, 409);
      else if (bool(b, 'create_person', false)) {
        personId = newId();
        const now = nowIso();
        await run(env, 'INSERT INTO people (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)', personId, name, now, now);
      } else {
        return json({ needs_person: true, name }, 409);
      }
    } else {
      await getPerson(env, personId);
    }
    const past = await all<{ text: string }>(env, "SELECT text FROM gift_ideas WHERE person_id = ? AND status = 'given'", personId);
    const dup = past.find((p) => similar(p.text, text));
    const id = newId(), now = nowIso();
    await run(env,
      `INSERT INTO gift_ideas (id, person_id, occasion_id, text, link, est_minor, currency, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, 'idea', ?, ?)`,
      id, personId, str(b, 'occasion_id', { required: false, max: 64 }), text,
      str(b, 'link', { required: false, max: 500 }), int(b, 'est_minor', { required: false, min: 0 }), now, now);
    return json({
      idea: await first<GiftIdea>(env, 'SELECT * FROM gift_ideas WHERE id = ?', id),
      warning: dup ? tr(settings, 'gifts.already_given', { text: dup.text }) : null,
    }, 201);
  });

  router.put('/api/gifts/ideas/:id', async ({ request, env, params, settings }) => {
    const idea = await first<GiftIdea>(env, 'SELECT * FROM gift_ideas WHERE id = ?', params.id);
    if (!idea) throw notFound('Idea not found');
    const b = await readJson(request);
    const status = 'status' in b ? oneOf(b, 'status', IDEA_STATUSES) : idea.status;
    const est = 'est_minor' in b ? int(b, 'est_minor', { required: false, min: 0 }) : idea.est_minor;
    const link = 'link' in b ? str(b, 'link', { required: false, max: 500 }) : idea.link;
    if (link && !/^https?:\/\//i.test(link)) throw badRequest('link must start with http:// or https://');
    const text = 'text' in b ? str(b, 'text', { max: 300 }) : idea.text;
    const today = todayIn(settings.timezone);
    let expenseId = idea.expense_tx_id;
    if (status === 'bought' && bool(b, 'record_expense', false)) {
      const paid = int(b, 'paid_minor', { required: false, min: 1 }) ?? est;
      if (!paid) throw badRequest('Give paid_minor (or an estimated price) to record the expense');
      const person = await getPerson(env, idea.person_id);
      const tx = await recordExpense(env, settings, {
        amountMinor: paid, categoryName: 'Gifts', date: today, note: `Gift for ${person.name}`, linkedRef: `gifts:${idea.id}`,
      });
      expenseId = tx.id;
    }
    await run(env,
      `UPDATE gift_ideas SET text = ?, link = ?, est_minor = ?, status = ?, bought_at = ?, given_at = ?, expense_tx_id = ?, updated_at = ? WHERE id = ?`,
      text, link, est, status,
      status !== 'idea' ? (idea.bought_at || today) : null,
      status === 'given' ? (idea.given_at || today) : null,
      expenseId, nowIso(), idea.id);
    return json({ idea: await first<GiftIdea>(env, 'SELECT * FROM gift_ideas WHERE id = ?', idea.id) });
  });

  router.delete('/api/gifts/ideas/:id', async ({ env, params }) => {
    if (!changes(await run(env, 'DELETE FROM gift_ideas WHERE id = ?', params.id))) throw notFound('Idea not found');
    return json({ ok: true });
  });
}

export const provider: TimedItemProvider = {
  module: 'gifts',
  async listTimedItems(env, settings) {
    const rows = await all<Occasion & { person_name: string }>(env,
      'SELECT o.*, p.name AS person_name FROM occasions o JOIN people p ON p.id = o.person_id');
    const items: TimedItem[] = [];
    for (const o of rows) {
      const start = occasionStart(o);
      items.push(makeItem({
        module: 'gifts', entityId: o.id, kind: 'occasion', title: occasionTitle(o, o.person_name, settings),
        date: start, tz: settings.timezone, recurrence: yearlyOn(o.month, o.day),
        alertsMinutesBefore: [nineAm(1)], updatedAt: o.updated_at,
      }));
      if (o.lead_days > 0) {
        const shifted = parseDate(addDays(start, -o.lead_days));
        items.push(makeItem({
          module: 'gifts', entityId: o.id, kind: 'buy_gift_by',
          title: tr(settings, 'gifts.buy_gift_for', { name: o.person_name.split(/\s+/)[0]! }),
          date: fmt(shifted.y, shifted.m, shifted.d), tz: settings.timezone, recurrence: yearlyOn(shifted.m, shifted.d),
          alertsMinutesBefore: [nineAm(0)], updatedAt: o.updated_at,
        }));
      }
    }
    return items;
  },
};
