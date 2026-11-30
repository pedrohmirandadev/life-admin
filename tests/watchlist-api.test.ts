// Watchlist API + weekly provider refresh. A local Router with watchlist.register and a fake fetch: no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Router } from '../worker/core/router.ts';
import { HttpError } from '../worker/core/http.ts';
import { getSettings, run, all } from '../worker/core/db.ts';
import { todayIn } from '../worker/core/dates.ts';
import { createD1, applyMigrations, createR2 } from '../scripts/shims.ts';
import { register, refreshStaleProviders } from '../worker/modules/watchlist.ts';
import type { Env } from '../worker/env.ts';

const TOKEN = 'fake-token-for-tests-only';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

interface Call { url: string; headers: Record<string, string> }
function fakeFetch(respond: (url: string) => Response | Promise<Response>): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, headers: Object.fromEntries(new Headers(init?.headers).entries()) });
    return respond(url);
  }) as typeof fetch;
  return { fetch: f, calls };
}
const ok = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const P = (id: number, name: string) => ({ provider_id: id, provider_name: name, logo_path: `/${id}.jpg` });

const detailsBody = {
  title: 'Filme', original_title: 'Film', release_date: '2020-01-02', poster_path: '/p.jpg',
  genres: [{ id: 1, name: 'Drama' }, { id: 2, name: 'Comédia' }],
  'watch/providers': { results: {
    US: { flatrate: [P(9, 'US only')] },
    BR: { buy: [P(3, 'Apple TV'), P(1, 'Netflix')], flatrate: [P(1, 'Netflix'), P(2, 'Max')], rent: [P(3, 'Apple TV')], free: [P(4, 'Pluto')], ads: [P(5, 'Tubi')] },
  } },
};

function setup(withKey: boolean, fetchImpl: typeof fetch): { env: Env; call: (m: string, path: string, body?: object) => Promise<{ status: number; data: Json }> } {
  const DB = createD1();
  applyMigrations(DB);
  const env: Env = { DB, VAULT: createR2(), ...(withKey ? { TMDB_API_KEY: TOKEN } : {}) };
  const router = new Router();
  register(router, { fetch: fetchImpl });
  const call = async (method: string, path: string, body?: object) => {
    const url = new URL('https://x.test' + path);
    const m = router.match(method, url.pathname);
    assert.ok(m && !('methodNotAllowed' in m), `no route ${method} ${path}`);
    const request = new Request(url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    try {
      const res = await m.handler({ request, env, url, params: m.params, settings: await getSettings(env) });
      return { status: res.status, data: await res.json() as Json };
    } catch (e) {
      if (e instanceof HttpError) return { status: e.status, data: { error: e.message } };
      throw e;
    }
  };
  return { env, call };
}

const tmdbFake = () => fakeFetch((url) => {
  if (url.includes('/search/multi')) return ok({ results: [{ id: 7, media_type: 'movie', title: 'Filme' }] });
  if (url.includes('/watch/providers') && !url.includes('append_to_response')) return ok({ results: { BR: { flatrate: [P(8, 'Fresh')] } } });
  return ok(detailsBody);
});

test('add from tmdb stores details', async () => {
  const { call } = setup(true, tmdbFake().fetch);
  const r = await call('POST', '/api/watchlist', { tmdb_id: 7, media: 'movie' });
  assert.equal(r.status, 201);
  assert.equal(r.data.item.title, 'Filme');
  assert.equal(r.data.item.status, 'want');
  assert.deepEqual(r.data.item.genres, ['Drama', 'Comédia']);
  assert.equal(r.data.item.providers.length, 5);
  assert.ok(r.data.item.providers_checked_on);
  assert.equal(r.data.item.poster_path, '/p.jpg');
  assert.equal((await call('GET', '/api/watchlist?status=want')).data.items.length, 1);
  assert.equal((await call('GET', '/api/watchlist?status=nope')).status, 400);
});

test('manual add without key works', async () => {
  const { fetch: f, calls } = tmdbFake();
  const { call } = setup(false, f);
  const r = await call('POST', '/api/watchlist', { title: 'Meu filme', media: 'movie', year: 1999 });
  assert.equal(r.status, 201);
  assert.equal(r.data.item.tmdb_id, null);
  assert.equal(r.data.item.year, 1999);
  assert.equal((await call('POST', '/api/watchlist', { title: 'Meu filme', media: 'movie' })).status, 201); // no tmdb id: no collision
  assert.equal(calls.length, 0);
  assert.equal((await call('POST', '/api/watchlist', { tmdb_id: 7, media: 'movie' })).status, 503);
  assert.equal((await call('POST', '/api/watchlist', { media: 'movie' })).status, 400);
});

test('search without key gives 503 message', async () => {
  const { fetch: f, calls } = tmdbFake();
  const { call } = setup(false, f);
  const r = await call('GET', '/api/watchlist/search?q=dark');
  assert.equal(r.status, 503);
  assert.equal(r.data.error, 'Add the TMDB_API_KEY secret to search TMDB. You can still add titles by name.');
  assert.equal(calls.length, 0);
});

test('search validates q and returns results', async () => {
  const { call } = setup(true, tmdbFake().fetch);
  assert.equal((await call('GET', '/api/watchlist/search?q=a')).status, 400);
  assert.equal((await call('GET', '/api/watchlist/search?q=' + 'x'.repeat(101))).status, 400);
  const r = await call('GET', '/api/watchlist/search?q=filme');
  assert.equal(r.status, 200);
  assert.equal(r.data.results[0].tmdb_id, 7);
});

test('duplicate gives 409', async () => {
  const { call } = setup(true, tmdbFake().fetch);
  assert.equal((await call('POST', '/api/watchlist', { tmdb_id: 7, media: 'movie' })).status, 201);
  const d = await call('POST', '/api/watchlist', { tmdb_id: 7, media: 'movie' });
  assert.equal(d.status, 409);
  assert.equal(d.data.error, 'Already on your list');
  assert.equal((await call('POST', '/api/watchlist', { tmdb_id: 7, media: 'tv' })).status, 201); // other media = other title
});

test('watched sets watched_on today, keeps an explicit date, sorts by watched_on desc', async () => {
  const { env, call } = setup(false, tmdbFake().fetch);
  const a = (await call('POST', '/api/watchlist', { title: 'A', media: 'movie' })).data.item;
  const b = (await call('POST', '/api/watchlist', { title: 'B', media: 'movie' })).data.item;
  const today = todayIn((await getSettings(env)).timezone);
  const r = await call('PUT', `/api/watchlist/${a.id}`, { status: 'watched', rating: 4, notes: 'good' });
  assert.equal(r.data.item.watched_on, today);
  assert.equal(r.data.item.rating, 4);
  assert.equal(r.data.item.notes, 'good');
  await call('PUT', `/api/watchlist/${b.id}`, { status: 'watched', watched_on: '2020-01-01' });
  assert.equal((await call('PUT', `/api/watchlist/${b.id}`, { watched_on: '2999-01-01' })).data.error, "Watched date can't be in the future");
  assert.deepEqual((await call('GET', '/api/watchlist?status=watched')).data.items.map((i: Json) => i.title), ['A', 'B']);
  const p = await call('PUT', `/api/watchlist/${a.id}`, { rating: null, progress: 'S2E5' });
  assert.equal(p.data.item.rating, null);
  assert.equal(p.data.item.progress, 'S2E5');
  assert.equal(p.data.item.watched_on, today);
  assert.equal((await call('PUT', `/api/watchlist/${a.id}`, { watched_on: 'nope' })).status, 400);
  assert.equal((await call('PUT', `/api/watchlist/${a.id}`, { status: 'bogus' })).status, 400);
  assert.equal((await call('PUT', '/api/watchlist/missing', { notes: 'x' })).status, 404);
});

test('rating 0 and 6 rejected', async () => {
  const { call } = setup(false, tmdbFake().fetch);
  const a = (await call('POST', '/api/watchlist', { title: 'A', media: 'tv' })).data.item;
  for (const rating of [0, 6, 2.5]) assert.equal((await call('PUT', `/api/watchlist/${a.id}`, { rating })).status, 400);
  for (const rating of [1, 5]) assert.equal((await call('PUT', `/api/watchlist/${a.id}`, { rating })).status, 200);
});

test('delete removes the title', async () => {
  const { call } = setup(false, tmdbFake().fetch);
  const a = (await call('POST', '/api/watchlist', { title: 'A', media: 'tv' })).data.item;
  assert.equal((await call('DELETE', `/api/watchlist/${a.id}`)).status, 200);
  assert.equal((await call('GET', '/api/watchlist')).data.items.length, 0);
  assert.equal((await call('DELETE', `/api/watchlist/${a.id}`)).status, 404);
});

test('manual refresh updates providers; titles added by name cannot refresh', async () => {
  const { call } = setup(true, tmdbFake().fetch);
  const a = (await call('POST', '/api/watchlist', { tmdb_id: 7, media: 'movie' })).data.item;
  const r = await call('POST', `/api/watchlist/${a.id}/refresh`);
  assert.deepEqual(r.data.item.providers.map((p: Json) => p.name), ['Fresh']);
  const m = (await call('POST', '/api/watchlist', { title: 'Manual', media: 'movie' })).data.item;
  assert.equal((await call('POST', `/api/watchlist/${m.id}/refresh`)).status, 400);
});

test('tmdb failures', async () => {
  const boom = fakeFetch(() => { throw new Error(`down ${TOKEN}`); });
  const { env, call } = setup(true, boom.fetch);
  const s = await call('GET', '/api/watchlist/search?q=filme');
  assert.equal(s.status, 502);
  assert.equal(s.data.error, 'TMDB is not responding right now');
  assert.ok(!JSON.stringify(s.data).includes(TOKEN));
  assert.equal((await call('POST', '/api/watchlist', { title: 'Offline', media: 'movie' })).status, 201); // by name still works
  assert.equal((await call('POST', '/api/watchlist', { tmdb_id: 7, media: 'movie' })).status, 502);
  const revoked = setup(true, fakeFetch(() => new Response('{}', { status: 401 })).fetch);
  const r = await revoked.call('GET', '/api/watchlist/search?q=filme');
  assert.equal(r.status, 503);
  assert.equal(r.data.error, 'TMDB rejected the API key');
  assert.deepEqual(await refreshStaleProviders(env, new Date(), boom.fetch), { refreshed: 0 });
  const dead = { DB: { prepare() { throw new Error('db down'); } }, VAULT: env.VAULT, TMDB_API_KEY: TOKEN } as unknown as Env;
  assert.deepEqual(await refreshStaleProviders(dead, new Date(), boom.fetch), { refreshed: 0 });
});

test('refresh picks only stale want/watching, max limit, oldest first, none without key', async () => {
  const { fetch: f, calls } = tmdbFake();
  const { env } = setup(true, f);
  const now = new Date('2026-12-01T12:00:00Z');
  const seed = async (id: string, tmdb: number | null, status: string, checked: string | null) => {
    await run(env, 'INSERT INTO watchlist (id, tmdb_id, media, title, status, providers_checked_on, added_at, updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, tmdb, 'movie', id, status, checked, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
  };
  await seed('never', 1, 'want', null);
  await seed('old', 2, 'watching', '2026-11-01');
  await seed('edge', 3, 'want', '2026-11-24'); // exactly 7 days before: stale
  await seed('fresh', 4, 'want', '2026-11-25'); // 6 days: not stale
  await seed('watched', 5, 'watched', null);
  await seed('dropped', 6, 'dropped', null);
  await seed('manual', null, 'want', null);
  await seed('extra', 8, 'want', '2026-11-10');
  assert.deepEqual(await refreshStaleProviders(env, now, f, 3), { refreshed: 3 });
  assert.equal(calls.length, 3);
  const done = (await all<{ id: string }>(env, "SELECT id FROM watchlist WHERE providers_checked_on = '2026-12-01' ORDER BY id")).map((x) => x.id);
  assert.deepEqual(done, ['extra', 'never', 'old']);
  assert.ok(calls.every((c) => c.headers.authorization === `Bearer ${TOKEN}`));
  assert.deepEqual(await refreshStaleProviders(env, now, f), { refreshed: 1 }); // only 'edge' is left
  assert.deepEqual(await refreshStaleProviders(setup(false, f).env, now, f), { refreshed: 0 });
});
