// Upkeep API, providers and renewals. A local Router (no index wiring yet) on the real in-memory D1 shim.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Router } from '../worker/core/router.ts';
import { HttpError, json } from '../worker/core/http.ts';
import { getSettings, setSetting } from '../worker/core/db.ts';
import { addDays, todayIn } from '../worker/core/dates.ts';
import { collectItems } from '../worker/core/timed-items.ts';
import { createD1, applyMigrations, createR2 } from '../scripts/shims.ts';
import * as upkeep from '../worker/modules/upkeep.ts';
import * as gifts from '../worker/modules/gifts.ts';
import * as vault from '../worker/modules/vault.ts';
import { TEMPLATES } from '../worker/modules/upkeep-templates.ts';
import { templateApplyItems, templateDefaultChecked } from '../app/upkeep/template-payload.ts';
import type { Env } from '../worker/env.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
let env: Env;
let router: Router;
let today = '';
const ORIGIN = 'https://life.example.workers.dev';

beforeEach(async () => {
  const DB = createD1();
  applyMigrations(DB);
  env = { DB, VAULT: createR2(), APP_PASSWORD: 'x', SESSION_SECRET: 'x'.repeat(40) };
  router = new Router();
  upkeep.register(router, [upkeep.provider, vault.provider]);
  gifts.register(router);
  today = todayIn((await getSettings(env)).timezone);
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

async function vehicle(km: number | null = 40000): Promise<Json> {
  const r = await call('POST', '/api/upkeep/assets', { kind: 'vehicle', name: 'Civic', plate: 'ABC1D23', year: 2019, odometer_km: km });
  assert.equal(r.status, 201);
  return r.data.asset;
}

async function person(name = 'Ana'): Promise<Json> {
  const r = await call('POST', '/api/people', { name });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.person;
}

test('crud and area filter', async () => {
  const car = await vehicle();
  const house = (await call('POST', '/api/upkeep/assets', { kind: 'home', name: 'Flat' })).data.asset;
  assert.equal(house.odometer_km, null);
  assert.equal((await call('GET', '/api/upkeep/assets')).data.assets.length, 2);
  const bad = await call('POST', '/api/upkeep/items', { area: 'home', title: 'x', schedule: 'after_done', interval_km: 100, asset_id: house.id });
  assert.equal(bad.status, 400);

  const oil = await call('POST', '/api/upkeep/items', { area: 'car', asset_id: car.id, title: 'Oil', schedule: 'after_done', interval_months: 12, interval_km: 10000 });
  assert.equal(oil.status, 201, JSON.stringify(oil.data));
  assert.equal(oil.data.item.next_due_km, 50000);
  assert.equal(oil.data.item.next_due_date, addDays(today, 0).replace(/^\d{4}/, (y) => String(+y + 1)).replace(/-02-29$/, '-02-28'));
  assert.equal(oil.data.item.asset_name, 'Civic');
  assert.equal(oil.data.item.status, 'ok');
  await call('POST', '/api/upkeep/items', { area: 'home', asset_id: house.id, title: 'AC filter', schedule: 'after_done', interval_months: 3 });
  await call('POST', '/api/upkeep/items', { area: 'health', title: 'Dentist', schedule: 'once', next_due_date: addDays(today, 20), health_kind: 'checkup' });

  assert.equal((await call('GET', '/api/upkeep/items')).data.items.length, 3);
  const carItems = (await call('GET', '/api/upkeep/items?area=car')).data.items;
  assert.deepEqual(carItems.map((i: Json) => i.title), ['Oil']);
  assert.equal((await call('GET', '/api/upkeep/items?area=health')).data.items[0].person_name, null);
  assert.equal((await call('GET', '/api/upkeep/items?area=nope')).status, 400);

  const put = await call('PUT', `/api/upkeep/items/${oil.data.item.id}`, { title: 'Oil + filter', lead_days: 30 });
  assert.equal(put.data.item.title, 'Oil + filter');
  assert.equal(put.data.item.lead_days, 30);
  assert.equal((await call('PUT', `/api/upkeep/items/${oil.data.item.id}`, { lead_days: 500 })).status, 400);
  assert.equal((await call('GET', `/api/upkeep/items/${oil.data.item.id}`)).data.item.title, 'Oil + filter');
  assert.equal((await call('GET', '/api/upkeep/items/nope')).status, 404);
  assert.equal((await call('PUT', '/api/upkeep/items/nope', { title: 'x' })).status, 404);

  assert.equal((await call('DELETE', `/api/upkeep/items/${oil.data.item.id}`)).status, 200);
  assert.equal((await call('GET', '/api/upkeep/items?area=car')).data.items.length, 0);

  // archiving an asset hides it and its items, but keeps the rows
  assert.equal((await call('DELETE', `/api/upkeep/assets/${house.id}`)).status, 200);
  assert.equal((await call('GET', '/api/upkeep/assets')).data.assets.length, 1);
  assert.equal((await call('GET', '/api/upkeep/items?area=home')).data.items.length, 0);
});

test('odometer cannot decrease', async () => {
  const car = await vehicle(45000);
  const bad = await call('PUT', `/api/upkeep/assets/${car.id}/odometer`, { km: 44000 });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /Odometer can't go down \(last reading 45000 km\)/);
  const same = (await call('GET', '/api/upkeep/assets')).data.assets[0];
  assert.equal(same.odometer_km, 45000);
  const up = await call('PUT', `/api/upkeep/assets/${car.id}/odometer`, { km: 45600, on: today });
  assert.equal(up.data.asset.odometer_km, 45600);
  assert.equal(up.data.asset.odometer_on, today);
  assert.equal((await call('PUT', `/api/upkeep/assets/${car.id}/odometer`, { km: 45600 })).status, 200);
  assert.equal((await call('PUT', `/api/upkeep/assets/${car.id}/odometer`, { km: 46000, on: addDays(today, 1) })).status, 400);
  const home = (await call('POST', '/api/upkeep/assets', { kind: 'home', name: 'Flat' })).data.asset;
  assert.equal((await call('PUT', `/api/upkeep/assets/${home.id}/odometer`, { km: 5 })).status, 400);

  // a done entry with a typo'd, lower reading is rejected too and leaves everything untouched
  const item = (await call('POST', '/api/upkeep/items', { area: 'car', asset_id: car.id, title: 'Oil', schedule: 'after_done', interval_km: 10000 })).data.item;
  const done = await call('POST', `/api/upkeep/items/${item.id}/done`, { done_on: today, odometer_km: 4600 });
  assert.equal(done.status, 400);
  assert.equal((await call('GET', `/api/upkeep/items/${item.id}/log`)).data.log.length, 0);
});

test('done date rules', async () => {
  const car = await vehicle(40000);
  const item = (await call('POST', '/api/upkeep/items', { area: 'car', asset_id: car.id, title: 'Oil', schedule: 'after_done', interval_months: 6, interval_km: 10000 })).data.item;
  const future = await call('POST', `/api/upkeep/items/${item.id}/done`, { done_on: addDays(today, 1) });
  assert.equal(future.status, 400);
  assert.equal(future.data.error, "Done date can't be in the future");
  assert.equal((await call('POST', `/api/upkeep/items/${item.id}/done`, { done_on: 'nope' })).status, 400);
  assert.equal((await call('POST', `/api/upkeep/items/${item.id}/done`, { done_on: today, cost_minor: 12.5 })).status, 400);
  assert.equal((await call('POST', `/api/upkeep/items/${item.id}/done`, { done_on: today, cost_minor: -1 })).status, 400);

  const first = await call('POST', `/api/upkeep/items/${item.id}/done`, { done_on: today, odometer_km: 41000, cost_minor: 25000, notes: 'Shell' });
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal(first.data.log.currency, 'BRL');
  assert.equal(first.data.log.cost_minor, 25000);
  assert.equal(first.data.item.next_due_km, 51000);
  assert.equal(first.data.item.last_done_on, today);
  const nextDue = first.data.item.next_due_date;
  assert.ok(nextDue > today);

  // an earlier date is logged but never moves next due backwards
  const older = await call('POST', `/api/upkeep/items/${item.id}/done`, { done_on: addDays(today, -90), odometer_km: 38000 });
  assert.equal(older.status, 200, JSON.stringify(older.data));
  assert.equal(older.data.item.next_due_date, nextDue);
  assert.equal(older.data.item.next_due_km, 51000);
  assert.equal((await call('GET', `/api/upkeep/items/${item.id}/log`)).data.log.length, 2);
  // the asset's odometer follows the higher reading only
  assert.equal((await call('GET', '/api/upkeep/assets')).data.assets[0].odometer_km, 41000);
});

test('done advances after_done, fixed and once', async () => {
  const doneOn = '2026-01-31';
  const monthly = (await call('POST', '/api/upkeep/items', { area: 'home', title: 'Filter', schedule: 'after_done', interval_months: 1, last_done_on: '2020-01-31' })).data.item;
  assert.equal(monthly.next_due_date, '2020-02-29');
  assert.equal(monthly.last_done_on, '2020-01-31');
  const m = await call('POST', `/api/upkeep/items/${monthly.id}/done`, { done_on: doneOn });
  assert.equal(m.data.item.next_due_date, '2026-02-28');

  const ipva = (await call('POST', '/api/upkeep/items', { area: 'car', asset_id: (await vehicle()).id, title: 'IPVA', schedule: 'fixed', fixed_rrule: 'FREQ=YEARLY;BYMONTH=1;BYMONTHDAY=20', next_due_date: '2026-01-20', is_renewal: 1 })).data.item;
  assert.equal(ipva.status, 'overdue');
  const f = await call('POST', `/api/upkeep/items/${ipva.id}/done`, { done_on: today });
  assert.ok(f.data.item.next_due_date > today && f.data.item.next_due_date.endsWith('-01-20'), f.data.item.next_due_date);

  const once = (await call('POST', '/api/upkeep/items', { area: 'health', title: 'Rx', schedule: 'once', next_due_date: addDays(today, 3), health_kind: 'prescription' })).data.item;
  const o = await call('POST', `/api/upkeep/items/${once.id}/done`, { done_on: today });
  assert.ok(o.data.item.archived_at);
  assert.equal((await call('GET', '/api/upkeep/items?area=health')).data.items.length, 0);
  assert.equal((await call('POST', `/api/upkeep/items/${once.id}/done`, { done_on: today })).status, 400);

  const again = (await call('POST', '/api/upkeep/items', { area: 'health', title: 'Rx2', schedule: 'once', next_due_date: addDays(today, 3) })).data.item;
  const r = await call('POST', `/api/upkeep/items/${again.id}/done`, { done_on: today, repeat_on: addDays(today, 60) });
  assert.equal(r.data.item.archived_at, null);
  assert.equal(r.data.item.next_due_date, addDays(today, 60));
});

test('person delete cascades', async () => {
  const ana = await person();
  const item = (await call('POST', '/api/upkeep/items', { area: 'health', person_id: ana.id, title: 'Psychiatrist Dr X', schedule: 'once', next_due_date: addDays(today, 5), health_kind: 'appointment' })).data.item;
  assert.equal(item.person_name, 'Ana');
  await call('POST', `/api/upkeep/items/${item.id}/done`, { done_on: today, repeat_on: addDays(today, 30) });
  const settings = await getSettings(env);
  assert.equal((await upkeep.provider.listTimedItems(env, settings)).length, 1);
  assert.equal((await call('DELETE', `/api/people/${ana.id}`)).status, 200);
  assert.equal((await call('GET', '/api/upkeep/items')).data.items.length, 0);
  assert.equal((await call('GET', `/api/upkeep/items/${item.id}/log`)).status, 404);
  assert.equal((await upkeep.provider.listTimedItems(env, settings)).length, 0);
  const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM upkeep_log').first<{ n: number }>();
  assert.equal(row!.n, 0);
  assert.equal((await call('POST', '/api/upkeep/items', { area: 'health', person_id: ana.id, title: 'x', schedule: 'once', next_due_date: today })).status, 400);
});

test('templates apply is idempotent', async () => {
  const car = await vehicle(30000);
  const list = (await call('GET', '/api/upkeep/templates')).data.templates;
  assert.ok(list.some((t: Json) => t.key === 'car.oil'));
  const body = { asset_id: car.id, items: [{ key: 'car.oil', last_done_on: addDays(today, -30) }, { key: 'car.ipva', due_date: addDays(today, 100) }, { key: 'car.brake_fluid' }] };
  const a = await call('POST', '/api/upkeep/templates/apply', body);
  assert.deepEqual(a.data, { created: 3, skipped: 0 });
  const b = await call('POST', '/api/upkeep/templates/apply', body);
  assert.deepEqual(b.data, { created: 0, skipped: 3 });
  const items = (await call('GET', '/api/upkeep/items?area=car')).data.items;
  assert.equal(items.length, 3);
  const ipva = items.find((i: Json) => i.template_key === 'car.ipva');
  assert.equal(ipva.is_renewal, 1);
  assert.equal(ipva.schedule, 'fixed');
  assert.match(ipva.fixed_rrule, /^FREQ=YEARLY;BYMONTH=\d+;BYMONTHDAY=\d+$/);
  const oil = items.find((i: Json) => i.template_key === 'car.oil');
  assert.equal(oil.next_due_km, 30500); // back-dated without km: current reading + 500
  assert.equal(oil.last_done_on, addDays(today, -30));

  // health: per person, so a second person is not a duplicate
  const ana = await person();
  const h1 = await call('POST', '/api/upkeep/templates/apply', { items: [{ key: 'health.dentist' }, { key: 'health.flu_vaccine' }] });
  assert.deepEqual(h1.data, { created: 2, skipped: 0 });
  assert.deepEqual((await call('POST', '/api/upkeep/templates/apply', { items: [{ key: 'health.dentist' }] })).data, { created: 0, skipped: 1 });
  assert.deepEqual((await call('POST', '/api/upkeep/templates/apply', { person_id: ana.id, items: [{ key: 'health.dentist' }] })).data, { created: 1, skipped: 0 });
  const flu = (await call('GET', '/api/upkeep/items?area=health')).data.items.find((i: Json) => i.template_key === 'health.flu_vaccine');
  assert.ok(flu.next_due_date >= today && flu.next_due_date.slice(5) === '04-01');
  assert.equal(flu.show_details, 0);

  // problems: unknown key, missing asset, fixed without a date, nothing created
  assert.equal((await call('POST', '/api/upkeep/templates/apply', { asset_id: car.id, items: [{ key: 'nope' }] })).status, 400);
  assert.equal((await call('POST', '/api/upkeep/templates/apply', { items: [{ key: 'car.insurance' }] })).status, 400);
  assert.equal((await call('POST', '/api/upkeep/templates/apply', { asset_id: car.id, items: [{ key: 'car.licensing' }] })).status, 400);
});

test('timed items are privacy-safe', async () => {
  const settings = await getSettings(env);
  const ana = await person();
  await call('POST', '/api/upkeep/items', { area: 'health', person_id: ana.id, title: 'Psychiatrist Dr X', notes: 'bring results', schedule: 'once', next_due_date: addDays(today, 5), health_kind: 'appointment', lead_days: 3 });
  let items = await upkeep.provider.listTimedItems(env, settings);
  assert.equal(items.length, 1);
  assert.equal(items[0]!.title, 'Health appointment');
  assert.equal(items[0]!.notes, null);
  assert.equal(items[0]!.kind, 'upkeep_due');
  assert.deepEqual(items[0]!.alertsMinutesBefore, [3 * 1440 - 540, -540]);
  assert.ok(!JSON.stringify(items).includes('Psychiatrist') && !JSON.stringify(items).includes('Ana'));

  await call('POST', '/api/upkeep/items', { area: 'health', person_id: ana.id, title: 'Psychiatrist Dr X', schedule: 'once', next_due_date: addDays(today, 6), health_kind: 'appointment', show_details: 1, notes: 'n', lead_days: 0 });
  items = await upkeep.provider.listTimedItems(env, settings);
  const detailed = items.find((i) => i.title.includes('Psychiatrist'))!;
  assert.equal(detailed.title, 'Psychiatrist Dr X — Ana');
  assert.deepEqual(detailed.alertsMinutesBefore, [-540]);

  const car = await vehicle();
  await call('POST', '/api/upkeep/items', { area: 'car', asset_id: car.id, title: 'IPVA', is_renewal: 1, schedule: 'once', next_due_date: addDays(today, 40) });
  await call('POST', '/api/upkeep/items', { area: 'car', asset_id: car.id, title: 'Oil', schedule: 'after_done', interval_km: 10000 });
  items = await upkeep.provider.listTimedItems(env, settings);
  assert.equal(items.find((i) => i.title === 'IPVA')!.kind, 'renewal_due');
  assert.equal(items.find((i) => i.title === 'IPVA')!.sourceRef.module, 'upkeep');
  assert.equal(items.length, 3, 'a km-only item has no date and is not a timed item');
  const agenda = await collectItems([upkeep.provider], env, settings);
  assert.equal(agenda.length, 3);
});

test('renewals merge vault and upkeep', async () => {
  const car = await vehicle();
  await env.DB.prepare(
    `INSERT INTO vault_docs (id, type, expiry_date, lead_days, enc_meta, enc_meta_iv, wrapped_key, wrapped_key_iv, created_at, updated_at)
     VALUES ('d1', 'passport', ?, 0, 'x', 'x', 'x', 'x', 'now', 'now')`).bind(addDays(today, 200)).run();
  await env.DB.prepare(
    `INSERT INTO vault_docs (id, type, expiry_date, lead_days, enc_meta, enc_meta_iv, wrapped_key, wrapped_key_iv, created_at, updated_at)
     VALUES ('d2', 'drivers_licence', ?, 0, 'x', 'x', 'x', 'x', 'now', 'now')`).bind(addDays(today, -5)).run();
  await call('POST', '/api/upkeep/items', { area: 'car', asset_id: car.id, title: 'Insurance', is_renewal: 1, schedule: 'once', next_due_date: addDays(today, 30) });
  await call('POST', '/api/upkeep/items', { area: 'home', title: 'AC filter', schedule: 'once', next_due_date: addDays(today, 10) });
  await call('POST', '/api/upkeep/items', { area: 'car', asset_id: car.id, title: 'Far', is_renewal: 1, schedule: 'once', next_due_date: addDays(today, 900) });
  const { renewals } = (await call('GET', '/api/upkeep/renewals')).data;
  const titles = renewals.map((r: Json) => r.title);
  assert.equal(renewals.length, 3, titles.join('|'));
  assert.deepEqual(renewals.map((r: Json) => r.date), [...renewals.map((r: Json) => r.date)].sort());
  assert.equal(renewals[0].module, 'vault');
  assert.equal(renewals[0].overdue, true);
  assert.equal(renewals[0].sourceRef.entityId, 'd2');
  assert.equal(renewals[1].title, 'Insurance');
  assert.equal(renewals[1].kind, 'renewal_due');
  assert.equal(renewals[1].overdue, false);
  assert.equal(renewals[2].module, 'vault');
  assert.ok(!titles.includes('AC filter'));
});

test('renewals leave out finance subscriptions and expand recurring ones', async () => {
  const { makeItem } = await import('../worker/core/timed-items.ts');
  const fake = {
    module: 'finance' as const,
    async listTimedItems(_e: Env, s: { timezone: string }) {
      return [
        makeItem({ module: 'finance', entityId: 'b1', kind: 'subscription_renewal', title: 'Netflix', date: addDays(today, 3), tz: s.timezone }),
        makeItem({ module: 'finance', entityId: 'b2', kind: 'renewal_due', title: 'Yearly thing', date: addDays(today, -100), tz: s.timezone, recurrence: 'FREQ=YEARLY' }),
      ];
    },
  };
  const r = new Router();
  upkeep.register(r, [fake]);
  const url = new URL(ORIGIN + '/api/upkeep/renewals');
  const m = r.match('GET', url.pathname);
  assert.ok(m && !('methodNotAllowed' in m));
  const res = await m.handler({ request: new Request(url), env, url, params: {}, settings: await getSettings(env) });
  const { renewals } = await res.json() as Json;
  assert.equal(renewals.length, 1);
  assert.equal(renewals[0].title, 'Yearly thing');
  assert.equal(renewals[0].overdue, false);
  assert.ok(renewals[0].date >= today);
});

test('due list: overdue first, km-only included', async () => {
  const car = await vehicle(49800);
  await call('POST', '/api/upkeep/items', { area: 'car', asset_id: car.id, title: 'Oil', schedule: 'after_done', interval_km: 10000, next_due_km: 50000 });
  await call('POST', '/api/upkeep/items', { area: 'home', title: 'Soon', schedule: 'once', next_due_date: addDays(today, 10) });
  await call('POST', '/api/upkeep/items', { area: 'home', title: 'Late', schedule: 'once', next_due_date: addDays(today, -3) });
  await call('POST', '/api/upkeep/items', { area: 'home', title: 'Later', schedule: 'once', next_due_date: addDays(today, 90) });
  const { items } = (await call('GET', '/api/upkeep/due?days=30')).data;
  assert.deepEqual(items.map((i: Json) => i.title), ['Late', 'Soon', 'Oil']);
  assert.equal(items[0].status, 'overdue');
  assert.equal(items[2].due_km, 50000);
  assert.equal(items[2].status, 'due_soon');
  assert.equal(items[2].asset_name, 'Civic');
});

async function assetOf(id: string): Promise<Json> {
  return (await call('GET', '/api/upkeep/assets')).data.assets.find((a: Json) => a.id === id);
}

test('odometer back-dating rules', async () => {
  const car = await vehicle(50000);
  const oil = (await call('POST', '/api/upkeep/items', { area: 'car', asset_id: car.id, title: 'Oil', schedule: 'after_done', interval_km: 10000 })).data.item;
  // (a) implausible: 48 km a week ago
  assert.equal((await call('POST', `/api/upkeep/items/${oil.id}/done`, { done_on: addDays(today, -7), odometer_km: 48 })).status, 400);
  // (b) higher than the current reading, dated in the past
  const b = await call('POST', `/api/upkeep/items/${oil.id}/done`, { done_on: addDays(today, -200), odometer_km: 52000 });
  assert.equal(b.status, 400);
  assert.match(b.data.error, /can't be higher than 50000 km/);
  // (c) odometer date moves backwards
  assert.equal((await call('PUT', `/api/upkeep/assets/${car.id}/odometer`, { km: 52000, on: addDays(today, -400) })).status, 400);
  const a = await assetOf(car.id);
  assert.equal(a.odometer_km, 50000);
  assert.equal(a.odometer_on, today);
  assert.equal((await call('GET', `/api/upkeep/items/${oil.id}/log`)).data.log.length, 0);
  // legit back-dated reading
  const ok = await call('POST', `/api/upkeep/items/${oil.id}/done`, { done_on: addDays(today, -7), odometer_km: 47500 });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.item.next_due_km, 57500);
  const after = await assetOf(car.id);
  assert.equal(after.odometer_km, 50000);
  assert.equal(after.odometer_on, today);
  // below an already logged earlier reading is rejected
  assert.equal((await call('POST', `/api/upkeep/items/${oil.id}/done`, { done_on: addDays(today, -3), odometer_km: 47000 })).status, 400);
});

test('item creation with odometer, area/asset kinds, repeat_on, lead days', async () => {
  const car = await vehicle(50000);
  const home = (await call('POST', '/api/upkeep/assets', { kind: 'home', name: 'Flat' })).data.asset;
  const mk = (body: object) => call('POST', '/api/upkeep/items', { title: 'T', schedule: 'after_done', interval_months: 6, ...body });
  assert.equal((await mk({ area: 'home', asset_id: home.id, odometer_km: 5 })).status, 400);
  assert.equal((await mk({ area: 'car', asset_id: car.id, last_done_on: today, odometer_km: 40000 })).status, 400);
  const good = await mk({ area: 'car', asset_id: car.id, interval_km: 10000, last_done_on: today, odometer_km: 51000 });
  assert.equal(good.status, 201, JSON.stringify(good.data));
  assert.equal(good.data.item.next_due_km, 61000);
  assert.equal((await assetOf(car.id)).odometer_km, 51000);
  assert.equal((await mk({ area: 'car', title: 'no asset' })).status, 400);
  assert.equal((await mk({ area: 'car', asset_id: home.id })).status, 400);
  assert.equal((await mk({ area: 'home', asset_id: car.id })).status, 400);
  assert.equal((await mk({ area: 'health', asset_id: home.id })).status, 400);
  const lead = await mk({ area: 'home', lead_days: 91 });
  assert.equal(lead.status, 400);
  assert.match(lead.data.error, /0 and 90/);
  assert.equal((await call('POST', '/api/upkeep/templates/apply', { asset_id: car.id, items: [{ key: 'home.ac_filter' }] })).status, 400);

  const once = (await mk({ area: 'home', schedule: 'once', interval_months: null, next_due_date: addDays(today, 2) })).data.item;
  assert.equal((await call('POST', `/api/upkeep/items/${once.id}/done`, { done_on: today, repeat_on: today })).status, 400);
  assert.equal((await call('POST', `/api/upkeep/items/${once.id}/done`, { done_on: addDays(today, -2), repeat_on: addDays(today, -1) })).status, 400);
  assert.equal((await call('POST', `/api/upkeep/items/${once.id}/done`, { done_on: today, repeat_on: addDays(today, 1) })).status, 200);
});

test('29 Feb fixed dates, renewal templates need a date, editing a fixed date regenerates the rule', async () => {
  const car = await vehicle();
  assert.equal((await call('POST', '/api/upkeep/templates/apply', { asset_id: car.id, items: [{ key: 'car.insurance' }] })).status, 400);
  assert.deepEqual((await call('POST', '/api/upkeep/templates/apply', { asset_id: car.id, items: [{ key: 'car.insurance', due_date: addDays(today, 90) }] })).data, { created: 1, skipped: 0 });
  const r = await call('POST', '/api/upkeep/templates/apply', { asset_id: car.id, items: [{ key: 'car.ipva', due_date: '2028-02-29' }] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const ipva = (await call('GET', '/api/upkeep/items?area=car')).data.items.find((i: Json) => i.template_key === 'car.ipva');
  assert.equal(ipva.fixed_rrule, 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=-1');
  const done = await call('POST', `/api/upkeep/items/${ipva.id}/done`, { done_on: today });
  assert.equal(done.data.item.next_due_date, '2029-02-28');
  const moved = await call('PUT', `/api/upkeep/items/${ipva.id}`, { next_due_date: '2029-03-15' });
  assert.equal(moved.data.item.fixed_rrule, 'FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=15');
});

test('template checklist defaults apply cleanly in every area', async () => {
  const car = await vehicle();
  const home = (await call('POST', '/api/upkeep/assets', { kind: 'home', name: 'Flat' })).data.asset;
  const ana = await person();
  for (const [area, link] of [['home', { asset_id: home.id }], ['car', { asset_id: car.id }], ['health', { person_id: ana.id }]] as const) {
    const list = TEMPLATES.filter((t) => t.area === area && t.for === 'person');
    const checked = Object.fromEntries(list.map((t) => [t.key, templateDefaultChecked(t)]));
    const items = templateApplyItems(list, checked, {});
    assert.ok(items.length > 0);
    assert.ok(!items.some((i) => TEMPLATES.find((t) => t.key === i.key)!.is_renewal), 'renewals are unticked by default');
    const r = await call('POST', '/api/upkeep/templates/apply', { ...link, items });
    assert.equal(r.status, 200, `${area}: ${JSON.stringify(r.data)}`);
    assert.equal(r.data.created, items.length);
  }
  // ticking a renewal with its date sends due_date, not last_done_on
  const ins = TEMPLATES.filter((t) => t.key === 'car.insurance' || t.key === 'car.oil');
  const date = addDays(today, 120);
  const payload = templateApplyItems(ins, { 'car.insurance': true, 'car.oil': true }, { 'car.insurance': date, 'car.oil': addDays(today, -10) });
  assert.deepEqual(payload, [{ key: 'car.oil', last_done_on: addDays(today, -10) }, { key: 'car.insurance', due_date: date }].sort((a, b) => ins.findIndex((t) => t.key === a.key) - ins.findIndex((t) => t.key === b.key)));
  assert.equal((await call('POST', '/api/upkeep/templates/apply', { asset_id: car.id, items: payload })).data.created, 1);
  const insItem = (await call('GET', '/api/upkeep/items?area=car')).data.items.find((i: Json) => i.template_key === 'car.insurance');
  assert.equal(insItem.next_due_date, date);
});

test('back-dated reading must also stay below later logged readings', async () => {
  const car = await vehicle(50000);
  const oil = (await call('POST', '/api/upkeep/items', { area: 'car', asset_id: car.id, title: 'Oil', schedule: 'after_done', interval_km: 10000 })).data.item;
  assert.equal((await call('POST', `/api/upkeep/items/${oil.id}/done`, { done_on: addDays(today, -10), odometer_km: 45000 })).status, 200);
  const r = await call('POST', `/api/upkeep/items/${oil.id}/done`, { done_on: addDays(today, -20), odometer_km: 49000 });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /can't be higher than 45000 km/);
  const high = await call('POST', `/api/upkeep/items/${oil.id}/done`, { done_on: addDays(today, -20), odometer_km: 51000 });
  assert.match(high.data.error, /A reading from before .* can't be higher than 50000 km/);
  assert.equal((await call('POST', `/api/upkeep/items/${oil.id}/done`, { done_on: addDays(today, -20), odometer_km: 44000 })).status, 200);
});

test('back-dated done without km: rejected on done, conservative on create', async () => {
  const car = await vehicle(58000);
  const oil = (await call('POST', '/api/upkeep/items', { area: 'car', asset_id: car.id, title: 'Oil', schedule: 'after_done', interval_km: 10000 })).data.item;
  const past = addDays(today, -30);
  const r = await call('POST', `/api/upkeep/items/${oil.id}/done`, { done_on: past });
  assert.equal(r.status, 400);
  assert.equal(r.data.error, `Enter the km reading from ${past} for this item`);
  assert.equal((await call('POST', `/api/upkeep/items/${oil.id}/done`, { done_on: today })).status, 200);
  const made = await call('POST', '/api/upkeep/items', { area: 'car', asset_id: car.id, title: 'Tyres', schedule: 'after_done', interval_km: 10000, last_done_on: past });
  assert.equal(made.data.item.next_due_km, 58500);
  assert.equal(made.data.item.status, 'due_soon');
  const ap = await call('POST', '/api/upkeep/templates/apply', { asset_id: car.id, items: [{ key: 'car.alignment', last_done_on: past }] });
  assert.equal(ap.data.created, 1);
  const al = (await call('GET', '/api/upkeep/items?area=car')).data.items.find((i: Json) => i.template_key === 'car.alignment');
  assert.equal(al.next_due_km, 58500);
});

test('archiving an asset archives its items; items can move to another asset', async () => {
  const a = await vehicle(1000);
  const b = await vehicle(2000);
  const item = (await call('POST', '/api/upkeep/items', { area: 'car', asset_id: a.id, title: 'Oil', schedule: 'after_done', interval_months: 6 })).data.item;
  assert.equal((await call('DELETE', `/api/upkeep/assets/${a.id}`)).status, 200);
  assert.equal((await call('GET', '/api/upkeep/items?area=car')).data.items.length, 0);
  const moved = await call('PUT', `/api/upkeep/items/${item.id}`, { asset_id: b.id, archived: false });
  assert.equal(moved.status, 200, JSON.stringify(moved.data));
  assert.equal(moved.data.item.asset_name, 'Civic');
  assert.equal((await call('GET', '/api/upkeep/items?area=car')).data.items.length, 1);
  const row = await env.DB.prepare('SELECT archived_at FROM upkeep_items WHERE id = ?').bind(item.id).first<{ archived_at: string | null }>();
  assert.equal(row!.archived_at, null);
  // editing an archived item whose asset is archived still works without moving it
  const c = await vehicle(5);
  const it2 = (await call('POST', '/api/upkeep/items', { area: 'car', asset_id: c.id, title: 'X', schedule: 'after_done', interval_months: 6 })).data.item;
  await call('DELETE', `/api/upkeep/assets/${c.id}`);
  assert.equal((await call('PUT', `/api/upkeep/items/${it2.id}`, { title: 'Y' })).status, 200);
});

test('km nudge ids are stable', async () => {
  const settings = await getSettings(env);
  const car = await vehicle(49700);
  const item = (await call('POST', '/api/upkeep/items', { area: 'car', asset_id: car.id, title: 'Oil', schedule: 'after_done', interval_km: 10000, next_due_km: 50000 })).data.item;
  const a = await upkeep.nudgeProvider.listNudges(env, settings);
  const b = await upkeep.nudgeProvider.listNudges(env, settings);
  assert.deepEqual(a.map((n) => n.id), b.map((n) => n.id));
  const km = a.find((n) => n.kind === 'upkeep_km_due')!;
  assert.equal(km.id, `upkeep:km:${item.id}:50000`);
  assert.equal(km.severity, 'warn');
  assert.equal(km.push, true);
  // reading is fresh, so no odometer nudge
  assert.ok(!a.some((n) => n.kind === 'upkeep_odometer'));

  await call('PUT', `/api/upkeep/assets/${car.id}/odometer`, { km: 50100 });
  const c = await upkeep.nudgeProvider.listNudges(env, settings);
  assert.equal(c.find((n) => n.kind === 'upkeep_km_due')!.severity, 'bad');

  // stale reading -> monthly odometer nudge, not pushed
  await env.DB.prepare('UPDATE upkeep_assets SET odometer_on = ? WHERE id = ?').bind(addDays(today, -61), car.id).run();
  const d = await upkeep.nudgeProvider.listNudges(env, settings);
  const odo = d.find((n) => n.kind === 'upkeep_odometer')!;
  assert.equal(odo.id, `upkeep:odometer:${car.id}:${today.slice(0, 7)}`);
  assert.equal(odo.push, false);
  assert.equal(odo.severity, 'info');

  // done moves the km target, so the old nudge disappears
  await call('POST', `/api/upkeep/items/${item.id}/done`, { done_on: today, odometer_km: 50100 });
  const e = await upkeep.nudgeProvider.listNudges(env, settings);
  assert.ok(!e.some((n) => n.kind === 'upkeep_km_due'));
});

async function pet(name = 'Thor', species = 'dog'): Promise<Json> {
  const id = crypto.randomUUID();
  await env.DB.prepare("INSERT INTO people (id, name, kind, species, created_at, updated_at) VALUES (?, ?, 'pet', ?, ?, ?)").bind(id, name, species, new Date().toISOString(), new Date().toISOString()).run();
  return { id, name };
}

test('pet item shows details by default', async () => {
  const thor = await pet();
  const r = await call('POST', '/api/upkeep/items', { area: 'health', person_id: thor.id, title: 'Rabies vaccine', schedule: 'once', next_due_date: addDays(today, 5), health_kind: 'vaccine' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.item.show_details, 1);
  const off = await call('POST', '/api/upkeep/items', { area: 'health', person_id: thor.id, title: 'Secret', schedule: 'once', next_due_date: addDays(today, 5), show_details: 0 });
  assert.equal(off.data.item.show_details, 0);
  const items = await upkeep.provider.listTimedItems(env, await getSettings(env));
  assert.ok(items.some((i) => i.title === 'Thor: Rabies vaccine'));
  assert.equal((await getSettings(env)).uiLanguage, 'en');
  assert.ok(items.some((i) => i.title === 'Pet care'));
  const ana = await person();
  const h = await call('POST', '/api/upkeep/items', { area: 'health', person_id: ana.id, title: 'Dentist', schedule: 'once', next_due_date: addDays(today, 5) });
  assert.equal(h.data.item.show_details, 0);
});

test('pet templates are for pets only (400 on mismatch) and filtered by species', async () => {
  const thor = await pet();
  const ana = await person();
  const forDog = (await call('GET', `/api/upkeep/templates?person_id=${thor.id}`)).data.templates;
  assert.ok(forDog.length && forDog.every((t: Json) => t.key.startsWith('pet.dog.') && t.for === 'pet'));
  const forMe = (await call('GET', '/api/upkeep/templates?person_id=')).data.templates;
  assert.ok(forMe.every((t: Json) => t.for === 'person'));
  assert.equal((await call('POST', '/api/upkeep/templates/apply', { person_id: ana.id, items: [{ key: 'pet.dog.v10' }] })).status, 400);
  assert.equal((await call('POST', '/api/upkeep/templates/apply', { items: [{ key: 'pet.dog.v10' }] })).status, 400);
  assert.equal((await call('POST', '/api/upkeep/templates/apply', { person_id: thor.id, items: [{ key: 'health.dentist' }] })).status, 400);
  assert.equal((await call('POST', '/api/upkeep/templates/apply', { person_id: thor.id, items: [{ key: 'pet.cat.v4' }] })).status, 400);
  const ok = await call('POST', '/api/upkeep/templates/apply', { person_id: thor.id, items: [{ key: 'pet.dog.flea' }, { key: 'pet.dog.v10' }] });
  assert.deepEqual(ok.data, { created: 2, skipped: 0 });
  const items = (await call('GET', '/api/upkeep/items?area=health')).data.items;
  assert.ok(items.every((i: Json) => i.show_details === 1 && i.person_id === thor.id));
  assert.equal(items.find((i: Json) => i.template_key === 'pet.dog.flea').health_kind, 'other');
  assert.equal(items.find((i: Json) => i.template_key === 'pet.dog.flea').title, 'Flea and tick treatment');
  assert.deepEqual((await call('POST', '/api/upkeep/templates/apply', { person_id: thor.id, items: [{ key: 'pet.dog.flea' }] })).data, { created: 0, skipped: 1 });
});

test('deleting a pet cascades its items', async () => {
  const thor = await pet();
  await call('POST', '/api/upkeep/templates/apply', { person_id: thor.id, items: [{ key: 'pet.dog.deworm' }] });
  assert.equal((await call('GET', '/api/upkeep/items?area=health')).data.items.length, 1);
  await env.DB.prepare('DELETE FROM people WHERE id = ?').bind(thor.id).run();
  assert.equal((await call('GET', '/api/upkeep/items?area=health')).data.items.length, 0);
});

test('upkeep texts follow uiLanguage (provider, templates, nudges)', async () => {
  const pt = { ...(await getSettings(env)), uiLanguage: 'pt-BR' as const };
  const ana = await person();
  await call('POST', '/api/upkeep/items', { area: 'health', person_id: ana.id, title: 'Psychiatrist Dr X', schedule: 'once', next_due_date: addDays(today, 5), health_kind: 'vaccine' });
  const thor = await pet();
  await call('POST', '/api/upkeep/items', { area: 'health', person_id: thor.id, title: 'Secret', schedule: 'once', next_due_date: addDays(today, 5), show_details: 0 });
  const titles = (await upkeep.provider.listTimedItems(env, pt)).map((i) => i.title).sort();
  assert.deepEqual(titles, ['Cuidados do pet', 'Vacina pendente']);
  // templates are stored in the user's language
  const car = await vehicle(49700);
  await setSetting(env, 'uiLanguage', 'pt-BR');
  await call('POST', '/api/upkeep/templates/apply', { asset_id: car.id, items: [{ key: 'car.brake_fluid' }] });
  assert.equal((await call('GET', '/api/upkeep/items?area=car')).data.items[0].title, 'Troca do fluido de freio');
  await call('POST', '/api/upkeep/items', { area: 'car', asset_id: car.id, title: 'Oil', schedule: 'after_done', interval_km: 10000, next_due_km: 50000 });
  const km = (await upkeep.nudgeProvider.listNudges(env, pt)).find((n) => n.kind === 'upkeep_km_due')!;
  assert.equal(km.title, 'Em breve: Oil');
  assert.match(km.body ?? "", /vence aos 50\.000 km/);
});
