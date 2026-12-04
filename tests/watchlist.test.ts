// Watchlist: TMDB client + API + provider refresh. No network: every call gets a fake fetch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { searchTitles, getDetails, getProviders, TmdbError } from '../worker/integrations/tmdb.ts';

const TOKEN = 'fake-token-for-tests-only';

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

test('search maps movie and tv, drops person', async () => {
  const { fetch: f } = fakeFetch(() => ok({ results: [
    { id: 1, media_type: 'movie', title: 'Cidade de Deus', original_title: 'City of God', release_date: '2002-08-30', poster_path: '/a.jpg', overview: 'x' },
    { id: 2, media_type: 'tv', name: 'Dark', original_name: 'Dark', first_air_date: '2017-12-01', poster_path: null },
    { id: 3, media_type: 'person', name: 'Someone' },
  ] }));
  const r = await searchTitles(TOKEN, 'x', f);
  assert.deepEqual(r.map((x) => [x.tmdb_id, x.media, x.title, x.year]), [[1, 'movie', 'Cidade de Deus', 2002], [2, 'tv', 'Dark', 2017]]);
  assert.equal(r[0].original_title, 'City of God');
  assert.equal(r[1].poster_path, null);
});

test('search caps at 20', async () => {
  const { fetch: f } = fakeFetch(() => ok({ results: Array.from({ length: 30 }, (_, i) => ({ id: i + 1, media_type: 'movie', title: `T${i}` })) }));
  assert.equal((await searchTitles(TOKEN, 'tt', f)).length, 20);
});

test('search sends bearer and pt-BR', async () => {
  const { fetch: f, calls } = fakeFetch(() => ok({ results: [] }));
  await searchTitles(TOKEN, 'cidade de deus', f);
  assert.equal(calls[0].headers.authorization, `Bearer ${TOKEN}`);
  assert.match(calls[0].url, /^https:\/\/api\.themoviedb\.org\/3\/search\/multi\?/);
  assert.match(calls[0].url, /language=pt-BR/);
  assert.match(calls[0].url, /query=cidade%20de%20deus/);
  assert.match(calls[0].url, /include_adult=false/);
});

const detailsBody = {
  title: 'Filme', original_title: 'Film', release_date: '2020-01-02', poster_path: '/p.jpg',
  genres: [{ id: 1, name: 'Drama' }, { id: 2, name: 'Comédia' }],
  'watch/providers': { results: {
    US: { flatrate: [P(9, 'US only')] },
    BR: { buy: [P(3, 'Apple TV'), P(1, 'Netflix')], flatrate: [P(1, 'Netflix'), P(2, 'Max')], rent: [P(3, 'Apple TV')], free: [P(4, 'Pluto')], ads: [P(5, 'Tubi')] },
  } },
};

test('details picks BR providers in order and dedupes', async () => {
  const { fetch: f, calls } = fakeFetch(() => ok(detailsBody));
  const d = await getDetails(TOKEN, 'movie', 42, f);
  assert.match(calls[0].url, /\/3\/movie\/42\?language=pt-BR&append_to_response=watch\/providers/);
  assert.deepEqual(d.providers.map((p) => [p.id, p.type]), [[1, 'flatrate'], [2, 'flatrate'], [4, 'free'], [5, 'ads'], [3, 'rent']]);
  assert.deepEqual(d.genres, ['Drama', 'Comédia']);
  assert.equal(d.year, 2020);
  assert.equal(d.title, 'Filme');
});

test('no BR providers gives []', async () => {
  const { fetch: f } = fakeFetch(() => ok({ ...detailsBody, 'watch/providers': { results: { US: { flatrate: [P(9, 'x')] } } } }));
  assert.deepEqual((await getDetails(TOKEN, 'tv', 1, f)).providers, []);
  const g = fakeFetch(() => ok({ results: {} }));
  assert.deepEqual(await getProviders(TOKEN, 'tv', 1, g.fetch), []);
  assert.match(g.calls[0].url, /\/3\/tv\/1\/watch\/providers$/);
});

test('getProviders uses the same BR rule', async () => {
  const { fetch: f } = fakeFetch(() => ok({ results: { BR: { flatrate: [P(1, 'Netflix')], rent: [P(1, 'Netflix'), P(7, 'Claro')] } } }));
  assert.deepEqual((await getProviders(TOKEN, 'movie', 1, f)).map((p) => [p.id, p.type]), [[1, 'flatrate'], [7, 'rent']]);
});

test('401 gives TmdbError 503', async () => {
  const { fetch: f } = fakeFetch(() => new Response('{}', { status: 401 }));
  await assert.rejects(searchTitles(TOKEN, 'ab', f), (e: unknown) => e instanceof TmdbError && e.status === 503 && e.message === 'TMDB rejected the API key');
});

test('500 and timeout give 502', async () => {
  const a = fakeFetch(() => new Response('boom', { status: 500 }));
  await assert.rejects(getProviders(TOKEN, 'movie', 1, a.fetch), (e: unknown) => e instanceof TmdbError && e.status === 502);
  const b = fakeFetch(() => { throw new DOMException('timed out', 'TimeoutError'); });
  await assert.rejects(searchTitles(TOKEN, 'ab', b.fetch), (e: unknown) => e instanceof TmdbError && e.status === 502 && e.message === 'TMDB is not responding right now');
  const c = fakeFetch(() => new Response('not json', { status: 200 }));
  await assert.rejects(searchTitles(TOKEN, 'ab', c.fetch), (e: unknown) => e instanceof TmdbError && e.status === 502);
});

test('error messages never contain the token', async () => {
  for (const respond of [
    () => new Response('{}', { status: 401 }),
    () => new Response(`bad ${TOKEN}`, { status: 500 }),
    () => { throw new Error(`network ${TOKEN}`); },
  ]) {
    const { fetch: f } = fakeFetch(respond);
    await assert.rejects(searchTitles(TOKEN, 'ab', f), (e: unknown) => e instanceof Error && !e.message.includes(TOKEN) && !String(e.stack).includes(TOKEN));
  }
});
