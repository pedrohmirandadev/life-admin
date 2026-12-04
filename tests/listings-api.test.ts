// Listings API: ingest (normalize, upsert, price history), the ranked list, detail, edits, visits and the visit TimedItem.
// A local Router with listings.register and the migrated local D1; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Router } from '../worker/core/router.ts';
import { HttpError } from '../worker/core/http.ts';
import { getSettings, first, run, nowIso } from '../worker/core/db.ts';
import { createD1, applyMigrations, createR2 } from '../scripts/shims.ts';
import { register, provider } from '../worker/modules/listings.ts';
import type { Env } from '../worker/env.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

function setup(): { env: Env; call: (m: string, path: string, body?: object, useEnv?: Env) => Promise<{ status: number; data: Json }> } {
  const DB = createD1();
  applyMigrations(DB);
  const env: Env = { DB, VAULT: createR2() };
  const router = new Router();
  register(router);
  const call = async (method: string, path: string, body?: object, useEnv: Env = env) => {
    const url = new URL('https://x.test' + path);
    const m = router.match(method, url.pathname);
    assert.ok(m && !('methodNotAllowed' in m), `no route ${method} ${path}`);
    const request = new Request(url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    try {
      const res = await m.handler({ request, env: useEnv, url, params: m.params, settings: await getSettings(useEnv) });
      return { status: res.status, data: await res.json() as Json };
    } catch (e) {
      if (e instanceof HttpError) return { status: e.status, data: { error: e.message } };
      throw e;
    }
  };
  return { env, call };
}

const res = (id: string, priceBRL: number, areaM2 = 50, neighborhood = 'Santana', parkingSpots: number | undefined = 1, city = 'São Paulo') => ({
  id, title: `Apto ${id}`, url: `https://www.chavesnamao.com.br/imovel/apartamento-a-venda-${id}/id-${id}/`,
  transaction: 'venda', propertyType: 'Apartamento', priceBRL, areaM2, bedrooms: 2, bathrooms: 1, parkingSpots,
  location: { city, state: 'SP', neighborhood }, imageUrl: `1/${id}/foto-1.jpg`,
});
const batch = (results: unknown[], neighbourhood = 'Santana', area_key = 'north', extra: object = {}) =>
  ({ area_key, neighbourhood, results, ...extra });

async function addGoal(env: Env): Promise<void> {
  const now = nowIso();
  await run(env, `INSERT INTO savings_goals (id, name, target_minor, currency, start_month, target_month, start_minor, monthly_return, status, created_at, updated_at)
    VALUES ('g1', 'House fund', 10000000, 'BRL', '2026-01', '2027-12', 5500000, '0.0075', 'active', ?, ?)`, now, now);
}

test('ingest stores good rows, counts new ones and drops bad ones', async () => {
  const { call } = setup();
  const r = await call('POST', '/api/listings/ingest', batch([res('1', 300000), res('2', 320000), res('3', 340000), res('4', 999999)]));
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { stored: 3, new: 3, cheaper: 0, dropped: 1 });
  const list = await call('GET', '/api/listings');
  assert.equal(list.data.listings.length, 3);
  const one = list.data.listings.find((l: Json) => l.external_id === '1');
  assert.equal(one.price_minor, 30_000_000);
  assert.equal(one.price_per_m2_minor, 600_000);
  assert.equal(one.is_new, true);
  assert.equal(one.near_metro, true);
  assert.equal(one.image_url, 'https://www.chavesnamao.com.br/imn/0640x0450/N/40/imoveis/1/1/foto-1.jpg');
});

test('re-ingest at a lower price marks it cheaper with the previous price', async () => {
  const { call } = setup();
  await call('POST', '/api/listings/ingest', batch([res('1', 300000), res('2', 320000)]));
  const again = await call('POST', '/api/listings/ingest', batch([res('1', 280000), res('2', 320000)]));
  assert.deepEqual(again.data, { stored: 2, new: 0, cheaper: 1, dropped: 0 });
  const cheaper = await call('GET', '/api/listings?filter=cheaper');
  assert.equal(cheaper.data.listings.length, 1);
  assert.equal(cheaper.data.listings[0].previous_price_minor, 30_000_000);
  assert.equal(cheaper.data.listings[0].price_minor, 28_000_000);
  const detail = await call('GET', `/api/listings/${cheaper.data.listings[0].id}`);
  assert.deepEqual(detail.data.prices.map((p: Json) => p.price_minor), [30_000_000, 28_000_000]);
});

test('a price rise is recorded but is not cheaper', async () => {
  const { call } = setup();
  await call('POST', '/api/listings/ingest', batch([res('1', 300000)]));
  const again = await call('POST', '/api/listings/ingest', batch([res('1', 310000)]));
  assert.equal(again.data.cheaper, 0);
  const list = await call('GET', '/api/listings');
  assert.equal(list.data.listings[0].is_cheaper, false);
  assert.equal(list.data.listings[0].previous_price_minor, 30_000_000);
});

test('the same flat in two batches is one row with one price row', async () => {
  const { env, call } = setup();
  await call('POST', '/api/listings/ingest', batch([res('1', 300000)]));
  await call('POST', '/api/listings/ingest', batch([res('1', 300000, 50, 'Santana')], 'Tucuruvi'));
  const list = await call('GET', '/api/listings');
  assert.equal(list.data.listings.length, 1);
  const n = await first<{ n: number }>(env, 'SELECT COUNT(*) AS n FROM listing_prices');
  assert.equal(n!.n, 1);
});

test('a hidden flat stays hidden when a search returns it again, and its last_seen_at moves', async () => {
  const { env, call } = setup();
  await call('POST', '/api/listings/ingest', batch([res('1', 300000)]));
  const id = (await call('GET', '/api/listings')).data.listings[0].id;
  await call('PUT', `/api/listings/${id}`, { status: 'hidden' });
  await run(env, "UPDATE listings SET last_seen_at = '2026-01-01T00:00:00.000Z' WHERE id = ?", id);
  await call('POST', '/api/listings/ingest', batch([res('1', 300000)]));
  const all = await call('GET', '/api/listings');
  assert.equal(all.data.listings.length, 0);
  assert.equal(all.data.hidden_count, 1);
  const hidden = await call('GET', '/api/listings?filter=hidden');
  assert.equal(hidden.data.listings[0].status, 'hidden');
  assert.ok(hidden.data.listings[0].last_seen_at > '2026-01-01T00:00:00.000Z');
});

test('PUT saves notes, condo + IPTU and status; a bad status is refused', async () => {
  const { call } = setup();
  await call('POST', '/api/listings/ingest', batch([res('1', 300000)]));
  const id = (await call('GET', '/api/listings')).data.listings[0].id;
  const r = await call('PUT', `/api/listings/${id}`, { status: 'saved', notes: 'Sunny, 3rd floor', condo_iptu_minor: 72_000 });
  assert.equal(r.status, 200);
  assert.equal(r.data.listing.status, 'saved');
  assert.equal(r.data.listing.notes, 'Sunny, 3rd floor');
  assert.equal(r.data.listing.condo_iptu_minor, 72_000);
  const saved = await call('GET', '/api/listings?filter=saved');
  assert.equal(saved.data.listings.length, 1);
  assert.equal((await call('PUT', `/api/listings/${id}`, { status: 'sold' })).status, 400);
  assert.equal((await call('PUT', '/api/listings/cnm:nope', { status: 'saved' })).status, 404);
  const cleared = await call('PUT', `/api/listings/${id}`, { condo_iptu_minor: null, notes: '' });
  assert.equal(cleared.data.listing.condo_iptu_minor, null);
  assert.equal(cleared.data.listing.notes, null);
});

test('re-ingest never changes status, notes or condo + IPTU', async () => {
  const { call } = setup();
  await call('POST', '/api/listings/ingest', batch([res('1', 300000)]));
  const id = (await call('GET', '/api/listings')).data.listings[0].id;
  await call('PUT', `/api/listings/${id}`, { status: 'saved', notes: 'n', condo_iptu_minor: 50_000 });
  await call('POST', '/api/listings/ingest', batch([res('1', 290000)]));
  const l = (await call('GET', `/api/listings/${id}`)).data.listing;
  assert.deepEqual([l.status, l.notes, l.condo_iptu_minor, l.price_minor], ['saved', 'n', 50_000, 29_000_000]);
});

test('without a house goal or purchase month there is no down-payment check or cost', async () => {
  const { call } = setup();
  await call('POST', '/api/listings/ingest', batch([res('1', 300000)]));
  const list = await call('GET', '/api/listings');
  assert.equal(list.data.basis, null);
  assert.equal(list.data.listings[0].down_payment, null);
  assert.equal((await call('GET', `/api/listings/${list.data.listings[0].id}`)).data.cost, null);
});

test('with the house goal (Dec 2027) each listing gets a down-payment check and the detail a monthly cost', async () => {
  const { env, call } = setup();
  await addGoal(env);
  await call('POST', '/api/listings/ingest', batch([res('1', 300000), res('2', 450000)]));
  const list = await call('GET', '/api/listings');
  assert.equal(list.data.basis.month, '2027-12');
  const byId = (x: string) => list.data.listings.find((l: Json) => l.external_id === x);
  assert.equal(byId('1').down_payment.ok, true);
  assert.equal(byId('2').down_payment.ok, false);
  assert.ok(byId('2').down_payment.shortfall_minor > 0);
  await call('PUT', `/api/listings/${byId('1').id}`, { condo_iptu_minor: 70_000 });
  const cost = (await call('GET', `/api/listings/${byId('1').id}`)).data.cost;
  assert.equal(cost.system, 'sac');
  assert.ok(cost.first_installment_minor > 0);
  assert.equal(cost.condo_iptu_minor, 70_000);
  assert.equal(cost.monthly_total_minor, cost.first_installment_minor + 70_000);
});

test('ranking: with 5+ in a neighbourhood the cheapest per m² comes first and scores above the median', async () => {
  const { call } = setup();
  await call('POST', '/api/listings/ingest', batch([res('11', 300000), res('12', 250000), res('13', 350000), res('14', 275000), res('15', 325000)]));
  const l = (await call('GET', '/api/listings')).data.listings;
  assert.deepEqual(l.map((x: Json) => x.external_id), ['12', '14', '11', '15', '13']);
  assert.ok(Math.abs(l[0].vs_area - (-1 / 6)) < 1e-9);
  assert.equal(l[2].vs_area, 0);
  assert.equal(l[2].score, 60); // 40 at the median + parking 10 + Santana metro 10
});

test('ranking: under 5 listings in a neighbourhood falls back to the area median, then to neutral', async () => {
  const { call } = setup();
  await call('POST', '/api/listings/ingest', batch([res('21', 300000, 50, 'Vila Formosa', 0)], 'Vila Formosa', 'east'));
  const l = (await call('GET', '/api/listings')).data.listings[0];
  assert.equal(l.vs_area, null);
  assert.equal(l.near_metro, false);
  assert.equal(l.score, 40);
});

test('area searches record the "see all" link and total; foreign links are ignored', async () => {
  const { call } = setup();
  await call('POST', '/api/listings/ingest', batch([res('1', 300000)], 'Santana', 'north', { search_url: 'https://www.chavesnamao.com.br/apartamentos-a-venda/sp-sao-paulo/santana/', total_results: 1051 }));
  await call('POST', '/api/listings/ingest', batch([], 'Tucuruvi', 'north', { search_url: 'https://evil.test/', total_results: 3 }));
  const n = (await call('GET', '/api/listings')).data.neighbourhoods;
  const santana = n.find((x: Json) => x.neighbourhood === 'Santana');
  assert.equal(santana.total_results, 1051);
  assert.equal(santana.search_url, 'https://www.chavesnamao.com.br/apartamentos-a-venda/sp-sao-paulo/santana/');
  assert.equal(n.find((x: Json) => x.neighbourhood === 'Tucuruvi').search_url, null);
});

test('ingest refuses a bad body', async () => {
  const { call } = setup();
  assert.equal((await call('POST', '/api/listings/ingest', { area_key: 'south', neighbourhood: 'X', results: [] })).status, 400);
  assert.equal((await call('POST', '/api/listings/ingest', { area_key: 'north', neighbourhood: 'X', results: 'no' })).status, 400);
  assert.equal((await call('POST', '/api/listings/ingest', batch(Array.from({ length: 61 }, (_, i) => res(String(i + 1), 300000))))).status, 400);
});

test('a visit becomes a TimedItem with the day-before and 2-hour alerts, and can be deleted', async () => {
  const { env, call } = setup();
  await call('POST', '/api/listings/ingest', batch([res('1', 300000)]));
  const id = (await call('GET', '/api/listings')).data.listings[0].id;
  const v = await call('POST', `/api/listings/${id}/visits`, { date: '2026-12-10', time: '14:00', notes: 'Ask about the garage' });
  assert.equal(v.status, 201);
  assert.equal((await call('POST', `/api/listings/${id}/visits`, { date: '2026-12-10', time: '25:00' })).status, 400);
  const settings = await getSettings(env);
  const items = await provider.listTimedItems(env, settings);
  assert.equal(items.length, 1);
  assert.equal(items[0]!.title, 'Visit: flat in Santana');
  assert.equal(items[0]!.kind, 'listing_visit');
  assert.equal(items[0]!.module, 'listings');
  assert.equal(items[0]!.allDay, false);
  assert.equal(items[0]!.time, '14:00');
  assert.deepEqual(items[0]!.alertsMinutesBefore, [1740, 120]);
  assert.equal(items[0]!.notes, 'https://www.chavesnamao.com.br/imovel/apartamento-a-venda-1/id-1/');
  assert.equal(items[0]!.sourceRef.entityId, v.data.visit.id);
  const list = await call('GET', '/api/listings');
  assert.equal(list.data.visits.length, 1);
  assert.equal(list.data.visits[0].neighbourhood, 'Santana');
  assert.equal(list.data.listings[0].next_visit.date, '2026-12-10');
  assert.equal((await call('DELETE', `/api/listings/visits/${v.data.visit.id}`)).status, 200);
  assert.equal((await provider.listTimedItems(env, settings)).length, 0);
});

test('visit title follows the UI language', async () => {
  const { env, call } = setup();
  await call('POST', '/api/listings/ingest', batch([res('1', 300000)]));
  const id = (await call('GET', '/api/listings')).data.listings[0].id;
  await call('POST', `/api/listings/${id}/visits`, { date: '2026-12-10', time: '08:30' });
  const items = await provider.listTimedItems(env, { ...(await getSettings(env)), uiLanguage: 'pt-BR' });
  assert.equal(items[0]!.title, 'Visita: apartamento em Santana');
  assert.deepEqual(items[0]!.alertsMinutesBefore, [1410, 120]);
});

// ---------------------------------------------------------------- final review fixes (D1 free plan: 50 queries per request)
function counting(env: Env): { env: Env; count: () => number } {
  let n = 0;
  const DB = { prepare: (sql: string) => { n++; return env.DB.prepare(sql); } } as unknown as Env['DB'];
  return { env: { ...env, DB }, count: () => n };
}
const sixty = (price = 300000, from = 100) => Array.from({ length: 60 }, (_, i) => res(String(from + i), price + i * 1000));

test('ingest: 60 new rows, then the same 60 with new prices, each stay within 10 D1 queries', async () => {
  const { env, call } = setup();
  const c1 = counting(env);
  const first60 = await call('POST', '/api/listings/ingest', batch(sixty()), c1.env);
  assert.deepEqual(first60.data, { stored: 60, new: 60, cheaper: 0, dropped: 0 });
  assert.ok(c1.count() <= 10, `first ingest used ${c1.count()} queries`);
  const c2 = counting(env);
  const again = await call('POST', '/api/listings/ingest', batch(sixty(290000)), c2.env);
  assert.deepEqual(again.data, { stored: 60, new: 0, cheaper: 60, dropped: 0 });
  assert.ok(c2.count() <= 10, `second ingest used ${c2.count()} queries`);
  const n = await first<{ n: number }>(env, 'SELECT COUNT(*) AS n FROM listing_prices');
  assert.equal(n!.n, 120);
});

test('ingest: a listing that lost its first price row gets one on the next search, even at the same price', async () => {
  const { env, call } = setup();
  await call('POST', '/api/listings/ingest', batch([res('1', 300000)]));
  await run(env, 'DELETE FROM listing_prices');
  await call('POST', '/api/listings/ingest', batch([res('1', 300000)]));
  const n = await first<{ n: number }>(env, 'SELECT COUNT(*) AS n FROM listing_prices');
  assert.equal(n!.n, 1);
});

test('ingest: the area follows the flat\'s own neighbourhood; flats outside every configured neighbourhood are dropped', async () => {
  const { call } = setup();
  const r = await call('POST', '/api/listings/ingest', batch([
    res('31', 300000, 60, 'Jardim Anália Franco'), res('32', 300000, 60, 'Vila Cardoso Franco'), res('33', 300000, 60, 'Santana'),
    res('34', 300000, 60, 'Centro'),
  ], 'Jardim Anália Franco', 'east'));
  assert.deepEqual(r.data, { stored: 2, new: 2, cheaper: 0, dropped: 2 });
  const l = (await call('GET', '/api/listings')).data.listings;
  assert.deepEqual(l.map((x: Json) => [x.external_id, x.area_key]).sort(), [['31', 'east'], ['33', 'north']]);
});

test('list: at most 200 listings by rank plus every saved one, with the total before the cap', async () => {
  const { call } = setup();
  for (let b = 0; b < 4; b++) await call('POST', '/api/listings/ingest', batch(sixty(300000, 1000 + b * 60)));
  const all = (await call('GET', '/api/listings')).data;
  assert.equal(all.listings.length, 200);
  assert.equal(all.total_count, 240);
  const last = (await call('GET', '/api/listings')).data.listings.at(-1);
  assert.ok(last);
  const worst = await call('GET', '/api/listings/cnm:1059');
  assert.equal(worst.status, 200);
  await call('PUT', '/api/listings/cnm:1059', { status: 'saved' });
  const after = (await call('GET', '/api/listings')).data;
  assert.equal(after.listings.length, 201);
  assert.ok(after.listings.some((x: Json) => x.id === 'cnm:1059'));
});

test('list: a suspect listing (over 60% below the median) is flagged and ranked after every plausible one', async () => {
  const { call } = setup();
  await call('POST', '/api/listings/ingest', batch([res('41', 300000), res('42', 310000), res('43', 320000), res('44', 330000), res('45', 340000), res('46', 4000, 83)]));
  const l = (await call('GET', '/api/listings')).data.listings;
  assert.equal(l.at(-1).external_id, '46');
  assert.equal(l.at(-1).suspect, true);
  assert.ok(l.slice(0, -1).every((x: Json) => x.suspect === false));
});

test('list: ?area= applies the 200 cap and the total within that area; a bad area is refused', async () => {
  const { call } = setup();
  for (let b = 0; b < 4; b++) await call('POST', '/api/listings/ingest', batch(sixty(300000, 2000 + b * 60)));
  await call('POST', '/api/listings/ingest', batch([res('51', 400000, 50, 'Gopoúva', 0, 'Guarulhos'), res('52', 410000, 50, 'Gopoúva', 0, 'Guarulhos'), res('53', 420000, 50, 'Picanço', 0, 'Guarulhos')], 'Gopoúva', 'guarulhos'));
  const g = (await call('GET', '/api/listings?area=guarulhos')).data;
  assert.deepEqual(g.listings.map((x: Json) => x.external_id).sort(), ['51', '52', '53']);
  assert.equal(g.total_count, 3);
  const all = (await call('GET', '/api/listings?area=all')).data;
  assert.equal(all.total_count, 243);
  assert.equal((await call('GET', '/api/listings?area=south')).status, 400);
});
