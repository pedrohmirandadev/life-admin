// Browser search client for Chaves na Mão's MCP service: call planning, budget, stops, reply parsing. Fake fetch only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planCalls, toolArgs, runSearch, cooldownUntil, type SearchCall } from '../lib/chavesnamao-client.ts';
import type { ListingIngestBody } from '../shared/types.ts';

interface Seen { neighbourhood: string; page: number; body: Record<string, unknown> }

const rpc = (payload: object): string => JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify(payload) }] } });
const reply = (results: unknown[], totalPages: number, extra: object = {}): Response =>
  new Response(rpc({ results, pagination: { page: 1, pageSize: 15, totalResults: totalPages * 15, totalPages }, searchUrl: 'https://www.chavesnamao.com.br/x/', ...extra }), { status: 200, headers: { 'content-type': 'application/json' } });

function fake(respond: (s: Seen, n: number) => Response | Promise<Response>): { fetch: typeof fetch; seen: Seen[] } {
  const seen: Seen[] = [];
  const f = (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { params: { arguments: { filters: { neighborhood: string }; page: number } } };
    const s = { neighbourhood: body.params.arguments.filters.neighborhood, page: body.params.arguments.page, body: body as unknown as Record<string, unknown> };
    seen.push(s);
    return respond(s, seen.length);
  }) as typeof fetch;
  return { fetch: f, seen };
}

function collector(): { ingest: (b: ListingIngestBody) => Promise<{ stored: number; new: number; cheaper: number; dropped: number }>; batches: ListingIngestBody[] } {
  const batches: ListingIngestBody[] = [];
  return { batches, ingest: async (b) => { batches.push(b); return { stored: b.results.length, new: b.results.length, cheaper: 0, dropped: 0 }; } };
}

const noProgress = (): void => {};

test('planCalls: all areas = 26 neighbourhoods, page 1 each', () => {
  const c = planCalls(['guarulhos', 'north', 'east']);
  assert.equal(c.length, 26);
  assert.ok(c.every((x) => x.page === 1));
});

test('planCalls: one area goes 3 pages deep, in neighbourhood order', () => {
  const east = planCalls(['east']);
  assert.equal(east.length, 24);
  assert.deepEqual(east.slice(0, 4).map((x) => [x.neighbourhood, x.page]), [['Tatuapé', 1], ['Tatuapé', 2], ['Tatuapé', 3], ['Penha', 1]]);
  assert.equal(planCalls(['north']).length, 27);
  assert.equal(planCalls(['guarulhos', 'north']).length, 18);
  assert.deepEqual(planCalls([]), []);
});

test('toolArgs: the profile filters, the page, no proximity', () => {
  const a = toolArgs({ area_key: 'guarulhos', neighbourhood: 'Vila Galvão', city: 'Guarulhos', page: 2 });
  assert.deepEqual(a, {
    filters: { transaction: 'venda', propertyType: 'apartamento', city: 'Guarulhos', state: 'SP', neighborhood: 'Vila Galvão', maxPrice: 450000, minArea: 50 },
    page: 2, pageSize: 15,
  });
});

test('runSearch: stops paging a neighbourhood at its last page and ingests one batch per neighbourhood', async () => {
  const { fetch, seen } = fake((s) => reply([{ id: `${s.neighbourhood}-${s.page}` }], s.neighbourhood === 'Tatuapé' ? 1 : 3));
  const { ingest, batches } = collector();
  const progress: [number, number, string][] = [];
  const sum = await runSearch(planCalls(['east']), { fetch, ingest, onProgress: (d, t, l) => progress.push([d, t, l]) });
  assert.equal(seen.filter((s) => s.neighbourhood === 'Tatuapé').length, 1);
  assert.equal(seen.filter((s) => s.neighbourhood === 'Penha').length, 3);
  assert.equal(batches.length, 8);
  assert.equal(batches[1]!.results.length, 3);
  assert.equal(batches[0]!.search_url, 'https://www.chavesnamao.com.br/x/');
  assert.equal(batches[0]!.total_results, 15);
  assert.equal(batches[0]!.area_key, 'east');
  assert.deepEqual({ searched: sum.searched, total: sum.total, stopped: sum.stopped, stored: sum.stored }, { searched: 8, total: 8, stopped: null, stored: 22 });
  assert.deepEqual(progress[0], [0, 8, 'Tatuapé']);
});

test('runSearch: a 429 stops the tap; finished neighbourhoods are kept, no further calls', async () => {
  const { fetch, seen } = fake((_s, n) => (n === 3 ? new Response('slow down', { status: 429 }) : reply([{ id: n }], 1)));
  const { ingest, batches } = collector();
  const sum = await runSearch(planCalls(['guarulhos', 'north', 'east']), { fetch, ingest, onProgress: noProgress });
  assert.equal(seen.length, 3);
  assert.equal(batches.length, 2);
  assert.equal(sum.stopped, 'refused');
  assert.equal(sum.searched, 2);
  assert.equal(sum.total, 26);
});

test('runSearch: a refusal mid-neighbourhood keeps the pages already fetched', async () => {
  const { fetch } = fake((_s, n) => (n === 3 ? new Response('', { status: 429 }) : reply([{ id: n }], 5)));
  const { ingest, batches } = collector();
  const sum = await runSearch(planCalls(['east']), { fetch, ingest, onProgress: noProgress });
  assert.equal(batches.length, 1);
  assert.equal(batches[0]!.results.length, 2);
  assert.equal(sum.stopped, 'refused');
});

test('runSearch: a server error, a JSON-RPC error and a timeout stop the tap with their reason', async () => {
  const err500 = fake(() => new Response('oops', { status: 500 }));
  assert.equal((await runSearch(planCalls(['east']), { fetch: err500.fetch, ...collector(), onProgress: noProgress })).stopped, 'failed');
  const rpcErr = fake(() => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'x' } }), { status: 200 }));
  assert.equal((await runSearch(planCalls(['east']), { fetch: rpcErr.fetch, ...collector(), onProgress: noProgress })).stopped, 'failed');
  const isErr = fake(() => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { isError: true, content: [{ type: 'text', text: 'bad' }] } }), { status: 200 }));
  assert.equal((await runSearch(planCalls(['east']), { fetch: isErr.fetch, ...collector(), onProgress: noProgress })).stopped, 'failed');
  const slow = fake(() => { throw new DOMException('The operation timed out.', 'TimeoutError'); });
  assert.equal((await runSearch(planCalls(['east']), { fetch: slow.fetch, ...collector(), onProgress: noProgress })).stopped, 'timeout');
  const offline = fake(() => { throw new TypeError('Failed to fetch'); });
  assert.equal((await runSearch(planCalls(['east']), { fetch: offline.fetch, ...collector(), onProgress: noProgress })).stopped, 'failed');
});

test('runSearch: reads an SSE reply', async () => {
  const sse = `event: message\ndata: ${rpc({ results: [{ id: 1 }, { id: 2 }], pagination: { totalPages: 1, totalResults: 2 }, searchUrl: null })}\n\n`;
  const { fetch } = fake(() => new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
  const { ingest, batches } = collector();
  const sum = await runSearch(planCalls(['east']).slice(0, 1), { fetch, ingest, onProgress: noProgress });
  assert.equal(sum.stopped, null);
  assert.equal(batches[0]!.results.length, 2);
});

test('runSearch: a neighbourhood with no results is reported and the tap continues', async () => {
  const { fetch } = fake((s) => (s.neighbourhood === 'Gopoúva' ? reply([], 0) : reply([{ id: 1, location: { neighborhood: s.neighbourhood } }], 1)));
  const { ingest, batches } = collector();
  const sum = await runSearch(planCalls(['guarulhos']), { fetch, ingest, onProgress: noProgress });
  assert.deepEqual(sum.empty, ['Gopoúva']);
  assert.equal(sum.searched, 9);
  assert.equal(batches.length, 9);
});

test('runSearch: never more than 30 calls a tap', async () => {
  const many: SearchCall[] = Array.from({ length: 40 }, (_, i) => ({ area_key: 'east', neighbourhood: `N${i}`, city: 'São Paulo', page: 1 }));
  const { fetch, seen } = fake(() => reply([], 1));
  await runSearch(many, { fetch, ...collector(), onProgress: noProgress });
  assert.equal(seen.length, 30);
});

test('runSearch: sends a JSON-RPC tools/call with both accept types', async () => {
  let headers: Headers | null = null;
  let body: Record<string, unknown> | null = null;
  let url = '';
  const f = (async (u: string | URL | Request, init?: RequestInit) => {
    url = String(u); headers = new Headers(init?.headers); body = JSON.parse(String(init?.body));
    return reply([], 1);
  }) as typeof fetch;
  await runSearch(planCalls(['east']).slice(0, 1), { fetch: f, ...collector(), onProgress: noProgress });
  assert.equal(url, 'https://www.chavesnamao.com.br/api/mcp/');
  assert.equal(headers!.get('content-type'), 'application/json');
  assert.equal(headers!.get('accept'), 'application/json, text/event-stream');
  assert.equal(body!.method, 'tools/call');
  assert.equal((body!.params as { name: string }).name, 'search_realty_listings');
});

test('cooldownUntil: 3 minutes, or 10 after a refusal', () => {
  assert.equal(cooldownUntil(0, null), 180_000);
  assert.equal(cooldownUntil(0, 'failed'), 180_000);
  assert.equal(cooldownUntil(0, 'refused'), 600_000);
});

// ---------------------------------------------------------------- final review fixes
test('runSearch: a neighbourhood whose results are all from other neighbourhoods is reported (spelling unknown to them)', async () => {
  const { fetch } = fake((s) => reply([{ id: 1, location: { neighborhood: s.neighbourhood === 'Gopoúva' ? 'Vila Galvão' : s.neighbourhood.toUpperCase() } }], 1));
  const { ingest, batches } = collector();
  const sum = await runSearch(planCalls(['guarulhos']), { fetch, ingest, onProgress: noProgress });
  assert.deepEqual(sum.empty, ['Gopoúva']);
  assert.equal(batches.length, 9);
});

test('runSearch: sends only the fields the app stores, at most 60 results per ingest', async () => {
  const big = (n: number, page: number) => Array.from({ length: n }, (_, i) => ({
    id: page * 100 + i, title: 'T', url: 'https://www.chavesnamao.com.br/imovel/x/', transaction: 'venda', propertyType: 'Apartamento',
    priceBRL: 300000, areaM2: 60, bedrooms: 2, bathrooms: 1, parkingSpots: 1, location: { city: 'São Paulo', state: 'SP', neighborhood: 'Tatuapé' },
    imageUrl: 'a/b.jpg', description: 'x'.repeat(5000), extra: { nested: true },
  }));
  const { fetch } = fake((s) => reply(big(25, s.page), 3));
  const { ingest, batches } = collector();
  await runSearch(planCalls(['east']).slice(0, 3), { fetch, ingest, onProgress: noProgress });
  assert.deepEqual(batches.map((b) => b.results.length), [60, 15]);
  const keys = Object.keys(batches[0]!.results[0] as object).sort();
  assert.deepEqual(keys, ['areaM2', 'bathrooms', 'bedrooms', 'id', 'imageUrl', 'location', 'parkingSpots', 'priceBRL', 'propertyType', 'title', 'transaction', 'url']);
  assert.equal(batches[1]!.search_url, 'https://www.chavesnamao.com.br/x/');
});

test('runSearch: onStart runs before the first call to Chaves na Mão', async () => {
  const events: string[] = [];
  const { fetch } = fake(() => { events.push('fetch'); return reply([], 1); });
  await runSearch(planCalls(['east']).slice(0, 1), { fetch, ...collector(), onProgress: noProgress, onStart: () => events.push('start') });
  assert.deepEqual(events, ['start', 'fetch']);
});
