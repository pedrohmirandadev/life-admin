// A title TMDB keeps failing on must not starve healthy titles or be retried every hour.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run, first } from '../worker/core/db.ts';
import { createD1, applyMigrations, createR2 } from '../scripts/shims.ts';
import { refreshStaleProviders } from '../worker/modules/watchlist.ts';
import { searchTitles } from '../worker/integrations/tmdb.ts';
import type { Env } from '../worker/env.ts';

const TOKEN = 'fake-token-for-tests-only';

test('failing titles are stamped and do not starve the healthy one', async () => {
  const DB = createD1();
  applyMigrations(DB);
  const env: Env = { DB, VAULT: createR2(), TMDB_API_KEY: TOKEN };
  for (let i = 1; i <= 6; i++) {
    await run(env, 'INSERT INTO watchlist (id, tmdb_id, media, title, status, added_at, updated_at) VALUES (?,?,?,?,?,?,?)',
      i === 6 ? 'good' : `bad${i}`, i, 'movie', 't', 'want', `2026-01-0${i}T00:00:00Z`, '2026-01-01T00:00:00Z');
  }
  const urls: string[] = [];
  const f = (async (input: string | URL | Request) => {
    const url = String(input);
    urls.push(url);
    if (url.includes('/movie/6/')) return new Response(JSON.stringify({ results: { BR: { flatrate: [{ provider_id: 1, provider_name: 'N', logo_path: null }] } } }), { status: 200 });
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  const now = new Date('2026-12-01T12:00:00Z');
  assert.deepEqual(await refreshStaleProviders(env, now, f), { refreshed: 0 });
  assert.equal(urls.length, 5);
  assert.deepEqual(await refreshStaleProviders(env, now, f), { refreshed: 1 });
  assert.equal(urls.length, 6); // bad ones were not called again the same day
  assert.equal((await first<{ providers_checked_on: string }>(env, "SELECT providers_checked_on FROM watchlist WHERE id = 'good'"))?.providers_checked_on, '2026-12-01');
  assert.deepEqual(await refreshStaleProviders(env, now, f), { refreshed: 0 });
  assert.equal(urls.length, 6);
  // a day later the bad ones are retried
  assert.deepEqual(await refreshStaleProviders(env, new Date('2026-12-02T12:00:00Z'), f), { refreshed: 0 });
  assert.equal(urls.length, 11);
});

test('a rejected key stops the run without stamping', async () => {
  const DB = createD1();
  applyMigrations(DB);
  const env: Env = { DB, VAULT: createR2(), TMDB_API_KEY: TOKEN };
  for (let i = 1; i <= 3; i++) {
    await run(env, 'INSERT INTO watchlist (id, tmdb_id, media, title, status, added_at, updated_at) VALUES (?,?,?,?,?,?,?)', `t${i}`, i, 'movie', 't', 'want', 'a', 'a');
  }
  let n = 0;
  const f = (async () => { n++; return new Response('{}', { status: 401 }); }) as typeof fetch;
  assert.deepEqual(await refreshStaleProviders(env, new Date(), f), { refreshed: 0 });
  assert.equal(n, 1);
  assert.equal((await first<{ c: number }>(env, 'SELECT COUNT(*) c FROM watchlist WHERE providers_checked_on IS NOT NULL'))?.c, 0);
});

test('image paths must be plain', async () => {
  const f = (async () => new Response(JSON.stringify({ results: [
    { id: 1, media_type: 'movie', title: 'A', poster_path: '/ok.jpg' },
    { id: 2, media_type: 'movie', title: 'B', poster_path: '/a/../x"onerror=1' },
  ] }), { status: 200 })) as typeof fetch;
  const r = await searchTitles(TOKEN, 'ab', f);
  assert.deepEqual(r.map((x) => x.poster_path), ['/ok.jpg', null]);
});
