// "Search now": the browser asks Chaves na Mão's official MCP service for flats, one neighbourhood (and page) at a time,
// and hands each neighbourhood's results to the app's Worker. Runs only when the user taps; never in the background.
// Their terms forbid automated collection: keep this sequential, capped and stopped at the first refusal.
import { LISTINGS, neighbourhoodKey } from '../shared/listings-config.ts';
import type { ListingAreaKey, ListingIngestBody, ListingIngestResult } from '../shared/types.ts';

export interface SearchCall { area_key: ListingAreaKey; neighbourhood: string; city: string; page: number }

export type StopReason = 'refused' | 'failed' | 'timeout';

export class SearchStop extends Error {
  readonly reason: StopReason;
  constructor(reason: StopReason) {
    super(`search stopped: ${reason}`);
    this.name = 'SearchStop';
    this.reason = reason;
  }
}

export interface RunSummary {
  /** Neighbourhoods searched to the end. */
  searched: number;
  /** Neighbourhoods in the plan. */
  total: number;
  stopped: StopReason | null;
  stored: number;
  new: number;
  cheaper: number;
  /** Neighbourhoods that returned no flat of their own (perhaps spelled differently on Chaves na Mão). */
  empty: string[];
}

/** The calls for the chosen areas: pages per neighbourhood = min(3, floor(30 / neighbourhoods)), at most 30 calls. */
export function planCalls(areas: ListingAreaKey[]): SearchCall[] {
  const hoods = LISTINGS.areas.filter((a) => areas.includes(a.key)).flatMap((a) => a.neighbourhoods.map((n) => ({ area_key: a.key, city: a.city, neighbourhood: n })));
  if (!hoods.length) return [];
  const pages = Math.max(1, Math.min(LISTINGS.maxPagesPerNeighbourhood, Math.floor(LISTINGS.budgetPerTap / hoods.length)));
  return hoods.flatMap((h) => Array.from({ length: pages }, (_, i) => ({ ...h, page: i + 1 }))).slice(0, LISTINGS.budgetPerTap);
}

export function toolArgs(c: SearchCall): Record<string, unknown> {
  return {
    filters: {
      transaction: LISTINGS.transaction, propertyType: LISTINGS.propertyType, city: c.city, state: 'SP',
      neighborhood: c.neighbourhood, maxPrice: LISTINGS.maxPriceBRL, minArea: LISTINGS.minAreaM2,
    },
    page: c.page,
    pageSize: 15,
  };
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The JSON-RPC message from a JSON body or an SSE stream (last `data:` line). */
function rpcMessage(text: string): unknown {
  const t = text.trim();
  if (t.startsWith('{')) return JSON.parse(t);
  const data = t.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim());
  if (!data.length) throw new SyntaxError('no data');
  return JSON.parse(data[data.length - 1]!);
}

interface Page { results: unknown[]; totalPages: number; totalResults: number | null; searchUrl: string | null }

let rpcId = 0;

/** One search page. Throws SearchStop: 'refused' on 429, 'timeout' when it takes over 10 s, 'failed' otherwise. */
export async function callSearch(c: SearchCall, f: typeof fetch): Promise<Page> {
  let res: Response;
  try {
    res = await f(LISTINGS.endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name: 'search_realty_listings', arguments: toolArgs(c) } }),
      signal: AbortSignal.timeout(LISTINGS.timeoutMs),
    });
  } catch (e) {
    const name = e instanceof Error || e instanceof DOMException ? e.name : '';
    throw new SearchStop(name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'failed');
  }
  if (res.status === 429) throw new SearchStop('refused');
  if (!res.ok) throw new SearchStop('failed');
  try {
    const msg = rpcMessage(await res.text());
    if (!isObj(msg) || 'error' in msg || !isObj(msg.result) || msg.result.isError === true) throw new SearchStop('failed');
    const content = msg.result.content;
    const first = Array.isArray(content) && isObj(content[0]) ? content[0].text : null;
    const payload: unknown = typeof first === 'string' ? JSON.parse(first) : null;
    if (!isObj(payload) || !Array.isArray(payload.results)) throw new SearchStop('failed');
    const pg = isObj(payload.pagination) ? payload.pagination : {};
    const num = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null);
    return {
      results: payload.results,
      totalPages: num(pg.totalPages) ?? 1,
      totalResults: num(pg.totalResults),
      searchUrl: typeof payload.searchUrl === 'string' ? payload.searchUrl : null,
    };
  } catch (e) {
    if (e instanceof SearchStop) throw e;
    throw new SearchStop('failed');
  }
}

export interface RunDeps {
  fetch: typeof fetch;
  /** Before the first call: the page records the cool-down here, so leaving mid-tap cannot start a second tap at once. */
  onStart?: () => void;
  ingest: (b: ListingIngestBody) => Promise<ListingIngestResult>;
  /** Before each neighbourhood: how many are done, how many in all, and the one starting now. */
  onProgress: (done: number, total: number, label: string) => void;
}

const INGEST_CHUNK = 60;
const KEEP = ['id', 'title', 'url', 'transaction', 'propertyType', 'priceBRL', 'areaM2', 'bedrooms', 'bathrooms', 'parkingSpots', 'location', 'imageUrl'] as const;

/** A search result with only the fields normalizeResult reads (location: city, state, neighborhood). */
function slimResult(raw: unknown): unknown {
  if (!isObj(raw)) return raw;
  const out: Obj = {};
  for (const k of KEEP) if (k in raw) out[k] = raw[k];
  if (isObj(raw.location)) out.location = { city: raw.location.city, state: raw.location.state, neighborhood: raw.location.neighborhood };
  return out;
}

/** Run the planned calls one at a time; hand each neighbourhood's results to `ingest`; stop at the first problem. */
export async function runSearch(calls: SearchCall[], deps: RunDeps): Promise<RunSummary> {
  const groups: SearchCall[][] = [];
  for (const c of calls) {
    const last = groups[groups.length - 1];
    if (last && last[0]!.neighbourhood === c.neighbourhood && last[0]!.area_key === c.area_key) last.push(c);
    else groups.push([c]);
  }
  const sum: RunSummary = { searched: 0, total: groups.length, stopped: null, stored: 0, new: 0, cheaper: 0, empty: [] };
  let budget: number = LISTINGS.budgetPerTap;
  deps.onStart?.();

  for (const group of groups) {
    if (budget <= 0) break;
    const head = group[0]!;
    deps.onProgress(sum.searched, sum.total, head.neighbourhood);
    const results: unknown[] = [];
    let searchUrl: string | null = null;
    let totalResults: number | null = null;
    let complete = false;
    try {
      for (const c of group) {
        if (budget <= 0) break;
        budget--;
        const p = await callSearch(c, deps.fetch);
        results.push(...p.results);
        if (c.page === 1) { searchUrl = p.searchUrl; totalResults = p.totalResults; }
        if (c.page >= p.totalPages || p.results.length === 0) { complete = true; break; }
        if (c === group[group.length - 1]) complete = true;
      }
    } catch (e) {
      if (!(e instanceof SearchStop)) throw e;
      sum.stopped = e.reason;
    }
    // Only the fields the app stores, at most 60 per request (the Worker's limit), whatever the service sends.
    const slim = results.map(slimResult);
    // A finished neighbourhood with no results is still sent once, to record its "see all" link.
    if (complete || slim.length) {
      for (let i = 0; i < Math.max(slim.length, 1); i += INGEST_CHUNK) {
        const r = await deps.ingest({ area_key: head.area_key, neighbourhood: head.neighbourhood, search_url: searchUrl, total_results: totalResults, results: slim.slice(i, i + INGEST_CHUNK) });
        sum.stored += r.stored;
        sum.new += r.new;
        sum.cheaper += r.cheaper;
      }
    }
    if (complete) {
      sum.searched++;
      // Their neighbourhood filter is loose: a name they don't know brings back other neighbourhoods' flats.
      const own = neighbourhoodKey(head.neighbourhood);
      if (!results.some((x) => isObj(x) && isObj(x.location) && typeof x.location.neighborhood === 'string' && neighbourhoodKey(x.location.neighborhood) === own)) {
        sum.empty.push(head.neighbourhood);
      }
    }
    if (sum.stopped) break;
  }
  return sum;
}

/** When the next tap is allowed (epoch ms): 3 minutes after a tap, 10 after Chaves na Mão refused one. */
export function cooldownUntil(nowMs: number, stopped: StopReason | null): number {
  return nowMs + (stopped === 'refused' ? LISTINGS.cooldownAfterRefusalMin : LISTINGS.cooldownMin) * 60_000;
}
