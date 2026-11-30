// Locale from settings in TMDB URLs, and watched_on cleared when a title leaves Watched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Router } from '../worker/core/router.ts';
import { getSettings, setSetting } from '../worker/core/db.ts';
import { todayIn } from '../worker/core/dates.ts';
import { createD1, applyMigrations, createR2 } from '../scripts/shims.ts';
import { register } from '../worker/modules/watchlist.ts';
import { searchTitles, getDetails } from '../worker/integrations/tmdb.ts';
import type { Env } from '../worker/env.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
const ok = (b: unknown): Response => new Response(JSON.stringify(b), { status: 200 });

function setup(urls: string[] = []) {
  const DB = createD1();
  applyMigrations(DB);
  const env: Env = { DB, VAULT: createR2(), TMDB_API_KEY: 'fake-token-for-tests-only' };
  const f = (async (input: string | URL | Request) => {
    urls.push(String(input));
    return String(input).includes('/search/') ? ok({ results: [] }) : ok({ title: 'T', genres: [] });
  }) as typeof fetch;
  const router = new Router();
  register(router, { fetch: f });
  const call = async (method: string, path: string, body?: object): Promise<Json> => {
    const url = new URL('https://x.test' + path);
    const m = router.match(method, url.pathname);
    assert.ok(m && !('methodNotAllowed' in m));
    const request = new Request(url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const res = await m.handler({ request, env, url, params: m.params, settings: await getSettings(env) });
    return res.json();
  };
  return { env, call };
}

test('language defaults to pt-BR and follows the parameter', async () => {
  const urls: string[] = [];
  const f = (async (u: string | URL | Request) => { urls.push(String(u)); return ok({ results: [], title: 'T' }); }) as typeof fetch;
  await searchTitles('t', 'ab', f);
  await searchTitles('t', 'ab', f, 'en-US');
  await getDetails('t', 'movie', 1, f, 'es-ES');
  assert.match(urls[0], /language=pt-BR/);
  assert.match(urls[1], /language=en-US/);
  assert.match(urls[2], /language=es-ES/);
});

test('routes pass settings.locale', async () => {
  const urls: string[] = [];
  const { env, call } = setup(urls);
  await setSetting(env, 'locale', 'en-GB');
  await call('GET', '/api/watchlist/search?q=dark');
  await call('POST', '/api/watchlist', { tmdb_id: 3, media: 'movie' });
  assert.equal(urls.length, 2);
  assert.ok(urls.every((u) => u.includes('language=en-GB')));
});

test('leaving Watched clears watched_on and keeps the rating; re-marking gives today', async () => {
  const { env, call } = setup();
  const a = (await call('POST', '/api/watchlist', { title: 'A', media: 'movie' })).item;
  const today = todayIn((await getSettings(env)).timezone);
  const w = (await call('PUT', `/api/watchlist/${a.id}`, { status: 'watched', rating: 4, watched_on: '2020-01-01' })).item;
  assert.equal(w.watched_on, '2020-01-01');
  const back = (await call('PUT', `/api/watchlist/${a.id}`, { status: 'watching' })).item;
  assert.equal(back.watched_on, null);
  assert.equal(back.rating, 4);
  const again = (await call('PUT', `/api/watchlist/${a.id}`, { status: 'watched' })).item;
  assert.equal(again.watched_on, today);
  const dropped = (await call('PUT', `/api/watchlist/${a.id}`, { status: 'dropped', watched_on: null })).item;
  assert.equal(dropped.watched_on, null);
});
