// Review API: shapes, marks, nudge timing and privacy. A local Router (the architect wires worker/index.ts in Task 9)
// on the real in-memory D1 shim, with an injectable clock.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Router } from '../worker/core/router.ts';
import { HttpError, json } from '../worker/core/http.ts';
import { getSettings, setSetting } from '../worker/core/db.ts';
import * as review from '../worker/modules/review.ts';
import * as finance from '../worker/modules/finance.ts';
import * as goals from '../worker/modules/goals.ts';
import * as gifts from '../worker/modules/gifts.ts';
import * as upkeep from '../worker/modules/upkeep.ts';
import { makeEnv, addBill, addTx, addGoal, contribute } from './review-helpers.ts';
import type { Env } from '../worker/env.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
const ORIGIN = 'https://life.example.workers.dev';
let env: ReturnType<typeof makeEnv>;
let router: Router;
let clock = new Date('2025-12-05T15:00:00Z');

beforeEach(() => {
  env = makeEnv();
  router = new Router();
  clock = new Date('2025-12-05T15:00:00Z'); // Friday 12:00 in Sao Paulo
  const providers = [finance.provider, goals.provider, gifts.provider, upkeep.provider];
  review.register(router, providers, { now: () => clock });
  upkeep.register(router, providers);
  gifts.register(router);
});

async function call(method: string, path: string, body?: object): Promise<{ status: number; data: Json }> {
  const url = new URL(ORIGIN + path);
  const m = router.match(method, url.pathname);
  if (!m || 'methodNotAllowed' in m) return { status: 404, data: null };
  const request = new Request(url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  try {
    const res = await m.handler({ request, env, url, params: m.params, settings: await getSettings(env) });
    return { status: res.status, data: await res.json() };
  } catch (e) {
    if (e instanceof HttpError) { const res = json({ error: e.message }, e.status); return { status: res.status, data: await res.json() }; }
    throw e;
  }
}

const nudgesAt = async (iso: string, patch: Record<string, unknown> = {}): Promise<Json[]> => {
  const settings = { ...(await getSettings(env)), ...patch };
  return review.buildReviewNudges(env as Env, settings, new Date(iso));
};

// ---------------------------------------------------------------- shapes
test('week review shape, result and next preview', async () => {
  await setSetting(env, 'monthlyIncomeMinor', 310000);
  addBill(env, { payee: 'Aluguel', amount: 100000, day: 3 });
  addTx(env, { date: '2025-12-03', amount: -100000, payee: 'Aluguel', category: 'cat_housing' });
  addTx(env, { date: '2025-12-04', amount: -12000, payee: 'Mercado', category: 'cat_groceries' });
  const r = await call('GET', '/api/review/week?start=2025-12-01');
  assert.equal(r.status, 200);
  const w = r.data;
  assert.deepEqual(Object.keys(w).sort(), ['budgets', 'by_category', 'end', 'goals', 'next', 'next7', 'result', 'reviewed_at', 'start', 'tidy', 'warning', 'watched']);
  assert.equal(w.start, '2025-12-01');
  assert.equal(w.end, '2025-12-07');
  assert.equal(w.result.spent_minor, 12000); // the rent payment is committed, not spent
  assert.equal(w.result.base_minor, Math.floor(210000 * 7 / 31));
  assert.deepEqual(w.by_category, [{ category_id: 'cat_groceries', category: 'Groceries', spent_minor: 12000 }]);
  assert.equal(w.next.week_start, '2025-12-08');
  assert.equal(w.next.spent_minor, 0);
  assert.equal(w.next.carry_minor, w.result.left_minor);
  assert.equal(w.next.left_minor, w.next.available_minor);
  assert.equal(w.reviewed_at, null);
  assert.deepEqual(Object.keys(w.warning).sort(), ['import_age_days', 'stale_accounts', 'tight_balance_minor', 'tight_date']);
  assert.equal(w.warning.import_age_days, null);
});

test('week defaults to the current week and moves a mid-week date to its Monday', async () => {
  assert.equal((await call('GET', '/api/review/week')).data.start, '2025-12-01');
  assert.equal((await call('GET', '/api/review/week?start=2025-12-10')).data.start, '2025-12-08');
  assert.equal((await call('GET', '/api/review/week?start=nope')).status, 400);
});

test('the next preview starts at carry 0 when the next week starts a new month', async () => {
  await setSetting(env, 'monthlyIncomeMinor', 310000);
  const w = (await call('GET', '/api/review/week?start=2025-12-22')).data; // next Monday is 29 Dec: still December
  assert.equal(w.next.month, '2025-12');
  const w2 = (await call('GET', '/api/review/week?start=2025-12-29')).data; // next Monday is 5 Jan
  assert.equal(w2.next.month, '2026-01');
  assert.equal(w2.next.carry_minor, 0);
});

test('month review shape and totals', async () => {
  clock = new Date('2025-12-05T15:00:00Z');
  await setSetting(env, 'monthlyIncomeMinor', 310000);
  addTx(env, { date: '2025-11-05', amount: 500000, payee: 'Salario', category: 'cat_income' });
  addTx(env, { date: '2025-11-06', amount: -30000, payee: 'Mercado', category: 'cat_groceries' });
  addTx(env, { date: '2025-11-07', amount: -20000, payee: 'Bar', category: 'cat_eating_out' });
  addTx(env, { date: '2025-11-08', amount: -999000, payee: 'Fatura', category: 'cat_card_payment' });
  addTx(env, { date: '2025-12-01', amount: -777, payee: 'Other month', category: 'cat_other' });
  const r = await call('GET', '/api/review/month'); // defaults to the previous month
  assert.equal(r.status, 200);
  const m = r.data;
  assert.deepEqual(Object.keys(m).sort(), ['birthdays', 'budgets_over', 'goals', 'income_minor', 'month', 'reviewed_at', 'saved_minor', 'spent_minor', 'top_categories', 'upkeep_done', 'watched', 'weeks_total', 'weeks_within']);
  assert.equal(m.month, '2025-11');
  assert.equal(m.spent_minor, 50000);
  assert.equal(m.income_minor, 500000);
  assert.deepEqual(m.top_categories, [{ category_id: 'cat_groceries', category: 'Groceries', spent_minor: 30000 }, { category_id: 'cat_eating_out', category: 'Eating out', spent_minor: 20000 }]);
  assert.equal(m.weeks_total, 4); // Mondays 3, 10, 17, 24 Nov all ended
  assert.ok(m.weeks_within >= 0 && m.weeks_within <= 4);
  assert.equal((await call('GET', '/api/review/month?month=2025-13')).status, 400);
});

test('year review shape, best month and defaults', async () => {
  clock = new Date('2026-01-03T15:00:00Z');
  addTx(env, { date: '2025-03-10', amount: -100000, payee: 'Caixinha', category: 'cat_savings' });
  addTx(env, { date: '2025-06-10', amount: -300000, payee: 'Caixinha', category: 'cat_savings' });
  addTx(env, { date: '2025-06-20', amount: 50000, payee: 'Resgate', category: 'cat_savings' });
  addTx(env, { date: '2025-06-21', amount: -40000, payee: 'Mercado', category: 'cat_groceries' });
  addTx(env, { date: '2025-02-02', amount: 800000, payee: 'Salario', category: 'cat_income' });
  const r = await call('GET', '/api/review/year');
  assert.equal(r.status, 200);
  const y = r.data;
  assert.deepEqual(Object.keys(y).sort(), ['best_month', 'house_fund', 'income_minor', 'months', 'reviewed_at', 'saved_minor', 'spent_minor', 'top_categories', 'top_films', 'upkeep_by_area', 'year']);
  assert.equal(y.year, '2025');
  assert.equal(y.months.length, 12);
  assert.equal(y.saved_minor, 350000);
  assert.equal(y.months[5].saved_minor, 250000);
  assert.equal(y.best_month, '2025-06');
  assert.ok(y.top_categories.every((c: Json) => typeof c.category_id === 'string'));
  assert.equal(y.spent_minor, 40000);
  assert.equal(y.income_minor, 800000);
  assert.equal(y.house_fund, null);
  assert.deepEqual(y.upkeep_by_area, { home: 0, car: 0, health: 0, other: 0 });
  assert.equal((await call('GET', '/api/review/year?year=20x5')).status, 400);
});

test('year review returns the house fund curve when a goal is linked', async () => {
  const g = addGoal(env, { name: 'House fund', target: 1200000, startMonth: '2025-01', targetMonth: '2025-12' });
  contribute(env, g, '2025-01', 100000);
  env.DB.raw.prepare("INSERT INTO house_plan (id, goal_id, updated_at) VALUES ('main', ?, '2025-01-01')").run(g);
  const y = (await call('GET', '/api/review/year?year=2025')).data;
  assert.equal(y.house_fund.length, 12);
  assert.equal(y.house_fund[0].actual_deposit_minor, 100000);
});

test('saved = net cat_savings transfers; goal contributions are not added', async () => {
  const g = addGoal(env, { target: 1200000, startMonth: '2025-11', targetMonth: '2026-10' });
  contribute(env, g, '2025-11', 100000);
  addTx(env, { date: '2025-11-05', amount: -200000, payee: 'Caixinha', category: 'cat_savings' });
  addTx(env, { date: '2025-11-20', amount: 50000, payee: 'Resgate', category: 'cat_savings' });
  addTx(env, { date: '2025-11-21', amount: -90000, payee: 'Fatura', category: 'cat_card_payment' });
  const m = (await call('GET', '/api/review/month?month=2025-11')).data;
  assert.equal(m.saved_minor, 150000);
  assert.equal(m.spent_minor, 0);
  assert.equal(m.goals.length, 1);
  assert.equal(m.goals[0].name, 'House fund');
});

test('unmatched bill is listed in the review of the week its payment window closes', async () => {
  addBill(env, { payee: 'Energia', amount: 20000, day: 3 }); // due 3 Dec, window closes Mon 15 Dec
  addBill(env, { payee: 'Internet', amount: 9000, day: 4 });
  addBill(env, { payee: 'Condominio', amount: 50000, day: 10 }); // due 10 Dec, window closes Mon 22 Dec
  addTx(env, { date: '2025-12-04', amount: -9000, payee: 'Internet', category: 'cat_utilities' });
  addTx(env, { date: '2025-12-16', amount: -1500, payee: 'Misterio', category: 'cat_other' });
  // The default Sunday flow: viewing the week of 22 Dec on Sunday 28 Dec.
  clock = new Date('2025-12-28T15:00:00Z');
  const w = (await call('GET', '/api/review/week')).data;
  assert.equal(w.start, '2025-12-22');
  assert.deepEqual(w.tidy.unmatched_bills.map((u: Json) => [u.payee, u.due]), [['Condominio', '2025-12-10']]);
  // The week before lists Energia (its window closed on the 15th); matched Internet never appears.
  const prev = (await call('GET', '/api/review/week?start=2025-12-15')).data;
  assert.deepEqual(prev.tidy.unmatched_bills.map((u: Json) => u.payee), ['Energia']);
  // Not yet: on Saturday 20 Dec the Condominio window is still open.
  clock = new Date('2025-12-20T15:00:00Z');
  assert.deepEqual((await call('GET', '/api/review/week?start=2025-12-15')).data.tidy.unmatched_bills.map((u: Json) => u.payee), ['Energia']);
  assert.deepEqual((await call('GET', '/api/review/week?start=2025-12-22')).data.tidy.unmatched_bills, []);
  assert.equal(w.tidy.uncategorised_count, 1);
  assert.equal(w.tidy.uncategorised[0].payee, 'Misterio');
  assert.equal(w.tidy.uncategorised[0].category, 'Other');
});

test('over-committed weeks count as within allowance only when nothing was spent', async () => {
  await setSetting(env, 'monthlyIncomeMinor', 100000);
  addBill(env, { payee: 'Aluguel', amount: 250000 });
  addTx(env, { date: '2025-11-05', amount: -620000, payee: 'Reforma', category: 'cat_housing' });
  const m = (await call('GET', '/api/review/month?month=2025-11')).data;
  assert.equal(m.weeks_total, 4);
  assert.equal(m.weeks_within, 3); // the week with R$ 6.200 spent is not within
});

test('next7 lists privacy-safe titles: health items stay generic', async () => {
  const made = await call('POST', '/api/upkeep/items', { area: 'health', title: 'HIV test', schedule: 'once', next_due_date: '2025-12-08', health_kind: 'exam' });
  assert.equal(made.status, 201, JSON.stringify(made.data));
  const w = (await call('GET', '/api/review/week?start=2025-12-01')).data;
  const titles: string[] = w.next7.map((i: Json) => i.title);
  assert.ok(titles.length >= 1);
  assert.ok(!titles.some((t) => /hiv/i.test(t)), titles.join('|'));
  assert.ok(w.next7.every((i: Json) => i.date >= '2025-12-05' && i.date <= '2025-12-11'));
});

test('next7 flags birthdays without a gift idea', async () => {
  const p = (await call('POST', '/api/people', { name: 'Ana' })).data.person;
  const o = await call('POST', `/api/people/${p.id}/occasions`, { type: 'birthday', month: 12, day: 8, lead_days: 0 });
  assert.equal(o.status, 201, JSON.stringify(o.data));
  let item = (await call('GET', '/api/review/week')).data.next7.find((i: Json) => i.kind === 'occasion');
  assert.equal(item.no_gift_idea, true);
  assert.equal((await call('POST', '/api/gifts/ideas', { person_id: p.id, text: 'Book' })).status, 201);
  item = (await call('GET', '/api/review/week')).data.next7.find((i: Json) => i.kind === 'occasion');
  assert.equal(item.no_gift_idea, undefined);
});

test('watched films of the week are listed', async () => {
  env.DB.raw.prepare("INSERT INTO watchlist (id, media, title, status, rating, watched_on, added_at, updated_at) VALUES ('w1', 'movie', 'Arrival', 'watched', 5, '2025-12-02', 'x', 'x')").run();
  env.DB.raw.prepare("INSERT INTO watchlist (id, media, title, status, rating, watched_on, added_at, updated_at) VALUES ('w2', 'movie', 'Old one', 'watched', 3, '2025-11-02', 'x', 'x')").run();
  assert.deepEqual((await call('GET', '/api/review/week?start=2025-12-01')).data.watched, [{ id: 'w1', title: 'Arrival' }]);
  const m = (await call('GET', '/api/review/month?month=2025-12')).data;
  assert.deepEqual(m.watched, [{ id: 'w1', title: 'Arrival', rating: 5 }]);
});

test('month review: upkeep done is privacy-safe and birthdays show gifts given', async () => {
  const made = await call('POST', '/api/upkeep/items', { area: 'health', title: 'HIV test', schedule: 'once', next_due_date: '2025-12-03', health_kind: 'exam' });
  const plain = await call('POST', '/api/upkeep/items', { area: 'home', title: 'Clean gutters', schedule: 'once', next_due_date: '2025-12-03' });
  assert.equal(plain.status, 201, JSON.stringify(plain.data));
  for (const it of [made.data.item, plain.data.item]) {
    const d = await call('POST', `/api/upkeep/items/${it.id}/done`, { done_on: '2025-12-04' });
    assert.equal(d.status, 200, JSON.stringify(d.data));
  }
  const m = (await call('GET', '/api/review/month?month=2025-12')).data;
  const titles = m.upkeep_done.map((u: Json) => u.title).sort();
  assert.deepEqual(titles, ['Clean gutters', 'Health exam']); // the generic title of upkeep's timedTitle
  assert.ok(!JSON.stringify(m).includes('HIV'));
  await setSetting(env, 'uiLanguage', 'pt-BR');
  const pt = (await call('GET', '/api/review/month?month=2025-12')).data;
  assert.ok(pt.upkeep_done.some((u: Json) => u.title === 'Exame de saúde'));
});

test('upkeepDone uses timedTitle privacy', async () => {
  const ana = (await call('POST', '/api/people', { name: 'Ana' })).data.person;
  const thor = (await call('POST', '/api/people', { name: 'Thor', kind: 'pet', species: 'dog' })).data.person;
  const make = async (b: Record<string, unknown>): Promise<string> => {
    const r = await call('POST', '/api/upkeep/items', { area: 'health', schedule: 'once', next_due_date: '2025-12-03', ...b });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const d = await call('POST', `/api/upkeep/items/${r.data.item.id}/done`, { done_on: '2025-12-04' });
    assert.equal(d.status, 200, JSON.stringify(d.data));
    return r.data.item.id;
  };
  await make({ title: 'Psychiatrist', health_kind: 'appointment', person_id: ana.id, show_details: false });
  await make({ title: 'Dentist', health_kind: 'checkup', person_id: ana.id, show_details: true });
  await make({ title: 'Deworming', health_kind: 'other', person_id: thor.id, show_details: false });
  await make({ title: 'V10 vaccine', health_kind: 'vaccine', person_id: thor.id, show_details: true });
  await make({ title: 'Blood test', health_kind: 'exam', show_details: false });

  const m = (await call('GET', '/api/review/month?month=2025-12')).data;
  const rows = m.upkeep_done.map((u: Json) => `${u.title}|${u.owner ?? ''}`).sort();
  assert.deepEqual(rows, ['Dentist — Ana|Ana', 'Health appointment|', 'Health exam|', 'Pet care|', 'Thor: V10 vaccine|Thor']);
  const text = JSON.stringify(m.upkeep_done);
  for (const secret of ['Psychiatrist', 'Deworming', 'Blood test']) assert.ok(!text.includes(secret), secret);

  // Same rule, same words as the calendar: Portuguese generic titles.
  await setSetting(env, 'uiLanguage', 'pt-BR');
  const pt = (await call('GET', '/api/review/month?month=2025-12')).data.upkeep_done.map((u: Json) => u.title);
  assert.ok(pt.includes('Cuidados do pet'), pt.join('|'));
  assert.ok(pt.includes('Consulta de saúde'), pt.join('|'));
});

// ---------------------------------------------------------------- marks
test('mark and unmark a review', async () => {
  const done = await call('POST', '/api/review/week/2025-12-01/done');
  assert.equal(done.status, 200);
  assert.match(done.data.reviewed_at, /^\d{4}-\d\d-\d\dT/);
  const again = await call('POST', '/api/review/week/2025-12-01/done'); // idempotent: keeps the first time
  assert.equal(again.data.reviewed_at, done.data.reviewed_at);
  assert.equal((await call('GET', '/api/review/week?start=2025-12-01')).data.reviewed_at, done.data.reviewed_at);
  assert.equal((await call('DELETE', '/api/review/week/2025-12-01/done')).status, 200);
  assert.equal((await call('GET', '/api/review/week?start=2025-12-01')).data.reviewed_at, null);

  await call('POST', '/api/review/month/2025-11/done');
  await call('POST', '/api/review/year/2025/done');
  assert.ok((await call('GET', '/api/review/month?month=2025-11')).data.reviewed_at);
  assert.ok((await call('GET', '/api/review/year?year=2025')).data.reviewed_at);
});

test('mark validation: period, key format, week key must be a Monday', async () => {
  assert.equal((await call('POST', '/api/review/decade/2025/done')).status, 400);
  assert.equal((await call('POST', '/api/review/week/2025-12-03/done')).status, 400); // a Wednesday
  assert.equal((await call('POST', '/api/review/month/2025-1/done')).status, 400);
  assert.equal((await call('POST', '/api/review/year/25/done')).status, 400);
  assert.equal((await call('DELETE', '/api/review/month/bad/done')).status, 400);
});

// ---------------------------------------------------------------- allowance endpoint
test('allowance endpoint is the current week; timezone decides Sunday night vs Monday', async () => {
  await setSetting(env, 'monthlyIncomeMinor', 310000);
  clock = new Date('2025-12-08T02:30:00Z'); // Sunday 23:30 in Sao Paulo
  const sun = (await call('GET', '/api/review/allowance')).data;
  assert.deepEqual(Object.keys(sun), ['allowance']);
  assert.equal(sun.allowance.week_start, '2025-12-01');
  clock = new Date('2025-12-08T03:30:00Z'); // Monday 00:30
  assert.equal((await call('GET', '/api/review/allowance')).data.allowance.week_start, '2025-12-08');
});

// ---------------------------------------------------------------- nudges
test('nudge timing: Sunday 17:59 none, 18:00 one, after done none', async () => {
  const id = 'review:week:2025-12-08';
  assert.deepEqual((await nudgesAt('2025-12-14T20:59:00Z')).filter((n) => n.id.startsWith('review:week')), []); // 17:59 local
  const at18 = (await nudgesAt('2025-12-14T21:00:00Z')).filter((n) => n.id.startsWith('review:week'));
  assert.equal(at18.length, 1);
  assert.equal(at18[0].id, id);
  assert.equal(at18[0].kind, 'review_week');
  assert.equal(at18[0].push, true);
  assert.equal(at18[0].module, 'review');
  await call('POST', '/api/review/week/2025-12-08/done');
  assert.deepEqual((await nudgesAt('2025-12-14T21:00:00Z')).filter((n) => n.id.startsWith('review:week')), []);
});

test('week nudge lasts until the next Sunday and follows settings.reviewHour', async () => {
  assert.equal((await nudgesAt('2025-12-15T12:00:00Z')).filter((n) => n.id === 'review:week:2025-12-08').length, 1); // Monday after
  assert.equal((await nudgesAt('2025-12-20T12:00:00Z')).filter((n) => n.id === 'review:week:2025-12-08').length, 1); // Saturday
  assert.equal((await nudgesAt('2025-12-21T20:00:00Z')).filter((n) => n.id.startsWith('review:week')).length, 0); // next Sunday 17:00, before 18
  assert.equal((await nudgesAt('2025-12-21T21:00:00Z')).filter((n) => n.id === 'review:week:2025-12-15').length, 1);
  assert.equal((await nudgesAt('2025-12-14T22:00:00Z', { reviewHour: 20 })).filter((n) => n.id.startsWith('review:week')).length, 0); // 19:00 < 20
  assert.equal((await nudgesAt('2025-12-14T23:00:00Z', { reviewHour: 20 })).filter((n) => n.id.startsWith('review:week')).length, 1); // 20:00
});

test('month nudge: from the 1st 09:00 for 7 days; year nudge: 1 Jan 10:00 for 14 days', async () => {
  const month = (iso: string) => nudgesAt(iso).then((l) => l.filter((n) => n.id.startsWith('review:month')));
  assert.equal((await month('2025-12-01T11:59:00Z')).length, 0); // 08:59 local
  const m = await month('2025-12-01T12:00:00Z'); // 09:00 local
  assert.equal(m.length, 1);
  assert.equal(m[0].id, 'review:month:2025-11');
  assert.equal((await month('2025-12-07T15:00:00Z')).length, 1);
  assert.equal((await month('2025-12-08T15:00:00Z')).length, 0);

  const year = (iso: string) => nudgesAt(iso).then((l) => l.filter((n) => n.id.startsWith('review:year')));
  assert.equal((await year('2026-01-01T12:59:00Z')).length, 0); // 09:59 local
  const y = await year('2026-01-01T13:00:00Z'); // 10:00 local
  assert.equal(y.length, 1);
  assert.equal(y[0].id, 'review:year:2025');
  assert.equal((await year('2026-01-14T15:00:00Z')).length, 1);
  assert.equal((await year('2026-01-15T15:00:00Z')).length, 0);
  await call('POST', '/api/review/year/2025/done');
  assert.equal((await year('2026-01-02T15:00:00Z')).length, 0);
});

test('push text has no amounts and follows uiLanguage', async () => {
  await setSetting(env, 'monthlyIncomeMinor', 310000);
  addTx(env, { date: '2025-11-03', amount: -123456, payee: 'Loja', category: 'cat_shopping' });
  const all = [
    ...await nudgesAt('2025-12-14T21:00:00Z'),
    ...await nudgesAt('2025-12-01T12:00:00Z'),
    ...await nudgesAt('2026-01-01T13:00:00Z'),
  ];
  assert.ok(all.length >= 3);
  const noAmounts = (n: Json): void => {
    const text = `${n.title} ${n.body ?? ''}`;
    assert.ok(!/R\$|\$|€|\d[.,]\d/.test(text), text);
    assert.ok(!/123/.test(text), text);
  };
  all.forEach(noAmounts);
  assert.ok(all.some((n) => n.title === 'Your weekly review is ready'));
  assert.ok(all.some((n) => n.title === 'November in review is ready'));
  assert.ok(all.some((n) => n.title === '2025 in review is ready'));

  const pt = [
    ...await nudgesAt('2025-12-14T21:00:00Z', { uiLanguage: 'pt-BR' }),
    ...await nudgesAt('2025-12-01T12:00:00Z', { uiLanguage: 'pt-BR' }),
    ...await nudgesAt('2026-01-01T13:00:00Z', { uiLanguage: 'pt-BR' }),
  ];
  pt.forEach(noAmounts);
  assert.ok(pt.some((n) => n.title === 'Sua revisão semanal está pronta'));
  assert.ok(pt.some((n) => n.title === 'A revisão de novembro está pronta'));
  assert.ok(pt.some((n) => n.title === 'A revisão de 2025 está pronta'));
  assert.ok(pt.every((n) => n.actions[0].label === 'Concluir revisão'));
});

test('by_category is net per category (refunds included) and sums to spent', async () => {
  await setSetting(env, 'monthlyIncomeMinor', 310000);
  addTx(env, { date: '2025-12-02', amount: -30000, payee: 'Mercado', category: 'cat_groceries' });
  addTx(env, { date: '2025-12-03', amount: -9000, payee: 'Loja', category: 'cat_shopping' });
  addTx(env, { date: '2025-12-04', amount: 12000, payee: 'Estorno Loja', category: 'cat_shopping' });
  const w = (await call('GET', '/api/review/week?start=2025-12-01')).data;
  assert.equal(w.by_category.reduce((s: number, c: Json) => s + c.spent_minor, 0), w.result.spent_minor);
  assert.equal(w.result.spent_minor, 27000);
});

test('nudgeProvider is the review module and lists through the same rules', async () => {
  assert.equal(review.nudgeProvider.module, 'review');
  assert.ok(Array.isArray(await review.nudgeProvider.listNudges(env, await getSettings(env))));
});

test('category rows carry category_id; budgets_over rows are objects', async () => {
  addTx(env, { date: '2025-11-06', amount: -30000, payee: 'Mercado', category: 'cat_groceries' });
  env.DB.raw.prepare("INSERT INTO budgets (id, category_id, limit_minor, currency, rollover, start_month, created_at, updated_at) VALUES ('b1', 'cat_groceries', 1000, 'BRL', 0, '2025-01', 'x', 'x')").run();
  const m = (await call('GET', '/api/review/month?month=2025-11')).data;
  assert.equal(m.top_categories[0].category_id, 'cat_groceries');
  assert.deepEqual(m.budgets_over, [{ category_id: 'cat_groceries', category: 'Groceries' }]);
  addTx(env, { date: '2025-12-02', amount: -500, payee: 'Mercado', category: 'cat_groceries' });
  const w = (await call('GET', '/api/review/week?start=2025-12-01')).data;
  assert.equal(w.by_category[0].category_id, 'cat_groceries');
});
