// Listings (v5 house hunting): flats for sale from the user's own "Search now" taps on Chaves na Mão.
// The browser calls Chaves na Mão and posts each neighbourhood's results here; this module never calls Chaves na Mão.
// Every listing returned is kept with its price history; search results never change status, notes or condo + IPTU.

import { json, readJson, str, int, oneOf, badRequest, notFound, type Body } from '../core/http.ts';
import { all, first, run, newId, nowIso } from '../core/db.ts';
import { isValidDate, todayIn } from '../core/dates.ts';
import { makeItem, type TimedItemProvider } from '../core/timed-items.ts';
import { tr } from '../core/i18n.ts';
import type { Router } from '../core/router.ts';
import type { Env } from '../env.ts';
import type {
  DownPaymentBasis, Listing, ListingAreaKey, ListingCost, ListingDetail, ListingIngestResult, ListingNeighbourhood,
  ListingStatus, ListingView, ListingVisit, ListingsResponse, Settings,
} from '../../shared/types.ts';
import { LISTINGS, areaOf, isMetroNeighbourhood, neighbourhoodKey } from '../../shared/listings-config.ts';
import { cheaperInfo, isNew, isSuspect, median, normalizeResult, score, type ListingInput } from './listings-core.ts';
import { costAtPrice, downPaymentCheck, houseBasis } from './house.ts';

const AREA_KEYS: readonly ListingAreaKey[] = ['guarulhos', 'north', 'east'];
const STATUSES: readonly ListingStatus[] = ['active', 'saved', 'hidden'];
const FILTERS = ['all', 'new', 'cheaper', 'saved', 'hidden'] as const;
type Filter = (typeof FILTERS)[number];
const MAX_RESULTS = 60;
const LIST_LIMIT = 200;
const DAY = 86_400_000;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

const listingId = (externalId: string): string => `cnm:${externalId}`;

// ---------------------------------------------------------------- ingest
// A batch is stored in a fixed number of statements (json_each), whatever its size: the D1 free plan allows
// 50 queries per request, and a row-by-row upsert used ~3 per flat.
interface Prepared extends ListingInput { id: string; area_key: ListingAreaKey }

async function ingest(env: Env, b: Body): Promise<ListingIngestResult> {
  const areaKey = oneOf(b, 'area_key', AREA_KEYS);
  const neighbourhood = str(b, 'neighbourhood', { max: 80 });
  if (!Array.isArray(b.results)) throw badRequest('results must be a list');
  if (b.results.length > MAX_RESULTS) throw badRequest(`results: at most ${MAX_RESULTS} per batch`);
  const searchUrl = typeof b.search_url === 'string' && b.search_url.startsWith(LISTINGS.urlPrefix) && b.search_url.length <= 500 ? b.search_url : null;
  const total = typeof b.total_results === 'number' && Number.isSafeInteger(b.total_results) && b.total_results >= 0 ? b.total_results : null;

  const now = nowIso();
  const out: ListingIngestResult = { stored: 0, new: 0, cheaper: 0, dropped: 0 };
  const rows: Prepared[] = [];
  const seen = new Set<string>();
  for (const raw of b.results) {
    const r = normalizeResult(raw);
    // The flat's own neighbourhood decides its area; one outside every configured neighbourhood is dropped.
    const area = r ? areaOf(r.city, r.neighbourhood) : null;
    if (!r || !area) { out.dropped++; continue; }
    if (seen.has(r.external_id)) continue; // the same flat twice in one batch counts once
    seen.add(r.external_id);
    rows.push({ ...r, id: listingId(r.external_id), area_key: area });
  }

  if (rows.length) {
    const ids = JSON.stringify(rows.map((r) => r.id));
    const old = new Map((await all<{ id: string; price_minor: number }>(env,
      'SELECT id, price_minor FROM listings WHERE id IN (SELECT value FROM json_each(?))', ids)).map((o) => [o.id, o.price_minor]));
    const payload = JSON.stringify(rows.map((r) => ({
      id: r.id, ext: r.external_id, url: r.url, title: r.title, type: r.property_type, price: r.price_minor, m2: r.area_m2,
      beds: r.bedrooms, baths: r.bathrooms, cars: r.parking, city: r.city, state: r.state, hood: r.neighbourhood, area: r.area_key, img: r.image_url,
    })));
    // Descriptive fields follow the latest search; the user's own fields (status, notes, condo + IPTU) are never touched.
    await run(env, `INSERT INTO listings (id, source, external_id, url, title, property_type, price_minor, area_m2, bedrooms, bathrooms,
        parking, city, state, neighbourhood, area_key, image_url, status, first_seen_at, last_seen_at, updated_at)
      SELECT json_extract(value, '$.id'), 'chavesnamao', json_extract(value, '$.ext'), json_extract(value, '$.url'), json_extract(value, '$.title'),
        json_extract(value, '$.type'), json_extract(value, '$.price'), json_extract(value, '$.m2'), json_extract(value, '$.beds'),
        json_extract(value, '$.baths'), json_extract(value, '$.cars'), json_extract(value, '$.city'), json_extract(value, '$.state'),
        json_extract(value, '$.hood'), json_extract(value, '$.area'), json_extract(value, '$.img'), 'active', ?, ?, ?
      FROM json_each(?) WHERE true
      ON CONFLICT(id) DO UPDATE SET url = excluded.url, title = excluded.title, property_type = excluded.property_type,
        price_minor = excluded.price_minor, area_m2 = excluded.area_m2, bedrooms = excluded.bedrooms, bathrooms = excluded.bathrooms,
        parking = excluded.parking, city = excluded.city, state = excluded.state, neighbourhood = excluded.neighbourhood,
        area_key = excluded.area_key, image_url = excluded.image_url, last_seen_at = excluded.last_seen_at, updated_at = excluded.updated_at`,
      now, now, now, payload);
    // A price row whenever the price differs from the last one recorded — or none was (self-healing).
    await run(env, `INSERT INTO listing_prices (listing_id, seen_at, price_minor)
      SELECT json_extract(j.value, '$.id'), ?, json_extract(j.value, '$.price') FROM json_each(?) j
      WHERE (SELECT p.price_minor FROM listing_prices p WHERE p.listing_id = json_extract(j.value, '$.id') ORDER BY p.id DESC LIMIT 1)
        IS NOT json_extract(j.value, '$.price')`, now, payload);
    for (const r of rows) {
      const before = old.get(r.id);
      out.stored++;
      if (before === undefined) out.new++;
      else if (r.price_minor < before) out.cheaper++;
    }
  }
  await run(env, `INSERT INTO listing_neighbourhoods (neighbourhood_key, neighbourhood, area_key, search_url, total_results, searched_at)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(neighbourhood_key) DO UPDATE SET neighbourhood = excluded.neighbourhood,
    area_key = excluded.area_key, search_url = excluded.search_url, total_results = excluded.total_results, searched_at = excluded.searched_at`,
    neighbourhoodKey(neighbourhood), neighbourhood, areaKey, searchUrl, total, now);
  return out;
}

// ---------------------------------------------------------------- views
type Row = Listing;
interface PriceRow { listing_id: string; seen_at: string; price_minor: number }

const perM2 = (l: Pick<Listing, 'price_minor' | 'area_m2'>): number => Math.round(l.price_minor / l.area_m2);

/** Neighbourhood key and metro flag per name, computed once (names repeat across thousands of rows). */
const placeCache = new Map<string, { key: string; metro: boolean }>();
function place(name: string): { key: string; metro: boolean } {
  let p = placeCache.get(name);
  if (!p) { p = { key: neighbourhoodKey(name), metro: isMetroNeighbourhood(name) }; placeCache.set(name, p); }
  return p;
}

function pushTo<K, V>(m: Map<K, V[]>, k: K, v: V): void {
  const list = m.get(k);
  if (list) list.push(v); else m.set(k, [v]);
}

/** Median price per m² by neighbourhood and by area, from active + saved listings seen in the last 60 days. */
function medians(rows: Row[], now: Date): { byHood: Map<string, number>; byArea: Map<string, number> } {
  const since = new Date(now.getTime() - LISTINGS.medianDays * DAY).toISOString();
  const hood = new Map<string, number[]>();
  const area = new Map<string, number[]>();
  for (const r of rows) {
    if (r.status === 'hidden' || r.last_seen_at < since) continue;
    pushTo(hood, place(r.neighbourhood).key, perM2(r));
    pushTo(area, r.area_key, perM2(r));
  }
  const pick = (m: Map<string, number[]>): Map<string, number> =>
    new Map([...m].filter(([, v]) => v.length >= LISTINGS.medianMin).map(([k, v]) => [k, median(v)!]));
  return { byHood: pick(hood), byArea: pick(area) };
}

function toView(r: Row, prices: PriceRow[], med: ReturnType<typeof medians>, basis: DownPaymentBasis | null, visit: ListingVisit | null, now: Date): ListingView {
  const pm2 = perM2(r);
  const where = place(r.neighbourhood);
  const m = med.byHood.get(where.key) ?? med.byArea.get(r.area_key) ?? null;
  const ch = cheaperInfo(prices, now);
  return {
    ...r,
    price_per_m2_minor: pm2,
    vs_area: m === null ? null : (pm2 - m) / m,
    score: score({ perM2: pm2, med: m, parking: r.parking, nearMetro: where.metro }),
    suspect: isSuspect(pm2, m),
    near_metro: where.metro,
    is_new: isNew(r.first_seen_at, now),
    is_cheaper: ch.is_cheaper,
    previous_price_minor: ch.previous_price_minor,
    down_payment: basis ? downPaymentCheck(r.price_minor, {
      fundMinor: basis.fund_minor, fgtsMinor: basis.fgts_minor, useFgts: basis.use_fgts, closingRate: basis.closing_rate, minDownShare: basis.min_down_share,
    }) : null,
    next_visit: visit,
  };
}

interface Context { rows: Row[]; prices: Map<string, PriceRow[]>; med: ReturnType<typeof medians>; basis: DownPaymentBasis | null; nextVisit: Map<string, ListingVisit> }

/** Everything the views need. With `one`, only that listing's area (for its medians), prices and visits are read. */
async function context(env: Env, settings: Settings, now: Date, one?: Row): Promise<Context> {
  const rows = one ? await all<Row>(env, 'SELECT * FROM listings WHERE area_key = ?', one.area_key) : await all<Row>(env, 'SELECT * FROM listings');
  const prices = new Map<string, PriceRow[]>();
  const priceRows = one
    ? await all<PriceRow>(env, 'SELECT listing_id, seen_at, price_minor FROM listing_prices WHERE listing_id = ? ORDER BY id', one.id)
    : await all<PriceRow>(env, 'SELECT listing_id, seen_at, price_minor FROM listing_prices ORDER BY listing_id, id');
  for (const p of priceRows) pushTo(prices, p.listing_id, p);
  const today = todayIn(settings.timezone, now);
  const nextVisit = new Map<string, ListingVisit>();
  const visitRows = one
    ? await all<ListingVisit>(env, 'SELECT * FROM listing_visits WHERE listing_id = ? AND date >= ? ORDER BY date, time', one.id, today)
    : await all<ListingVisit>(env, 'SELECT * FROM listing_visits WHERE date >= ? ORDER BY date, time', today);
  for (const v of visitRows) if (!nextVisit.has(v.listing_id)) nextVisit.set(v.listing_id, v);
  return { rows, prices, med: medians(rows, now), basis: await houseBasis(env, settings), nextVisit };
}

async function list(env: Env, settings: Settings, filter: Filter, area: ListingAreaKey | 'all', now: Date): Promise<ListingsResponse> {
  const c = await context(env, settings, now);
  // Medians use every area; the list, its 200 cap and its counts follow the chosen area.
  const views = c.rows.filter((r) => area === 'all' || r.area_key === area).map((r) => toView(r, c.prices.get(r.id) ?? [], c.med, c.basis, c.nextVisit.get(r.id) ?? null, now));
  const matching = views.filter((v) => {
    if (filter === 'hidden') return v.status === 'hidden';
    if (v.status === 'hidden') return false;
    if (filter === 'saved') return v.status === 'saved';
    if (filter === 'new') return v.is_new;
    if (filter === 'cheaper') return v.is_cheaper;
    return true;
  });
  // Suspect listings (typos, rent prices) go after every plausible one.
  matching.sort((a, b) => Number(a.suspect) - Number(b.suspect) || b.score - a.score || a.price_per_m2_minor - b.price_per_m2_minor || a.id.localeCompare(b.id));
  // Every tap adds up to 450 flats and none are deleted: send the best LIST_LIMIT, plus saved ones further down.
  const shown = matching.filter((v, i) => i < LIST_LIMIT || v.status === 'saved');
  const today = todayIn(settings.timezone, now);
  const visits = await all<ListingVisit & { neighbourhood: string }>(env,
    `SELECT v.*, l.neighbourhood FROM listing_visits v JOIN listings l ON l.id = v.listing_id WHERE v.date >= ? ORDER BY v.date, v.time`, today);
  const neighbourhoods = await all<ListingNeighbourhood>(env,
    'SELECT neighbourhood, area_key, search_url, total_results, searched_at FROM listing_neighbourhoods ORDER BY area_key, neighbourhood');
  return { listings: shown, total_count: matching.length, basis: c.basis, visits, neighbourhoods, hidden_count: views.filter((v) => v.status === 'hidden').length };
}

async function view(env: Env, settings: Settings, id: string, now: Date): Promise<ListingView> {
  const one = await first<Row>(env, 'SELECT * FROM listings WHERE id = ?', id);
  if (!one) throw notFound('Listing not found');
  const c = await context(env, settings, now, one);
  return toView(one, c.prices.get(one.id) ?? [], c.med, c.basis, c.nextVisit.get(one.id) ?? null, now);
}

async function detail(env: Env, settings: Settings, id: string, now: Date): Promise<ListingDetail> {
  const listing = await view(env, settings, id, now);
  const prices = await all<{ seen_at: string; price_minor: number }>(env, 'SELECT seen_at, price_minor FROM listing_prices WHERE listing_id = ? ORDER BY id', id);
  const visits = await all<ListingVisit>(env, 'SELECT * FROM listing_visits WHERE listing_id = ? ORDER BY date, time', id);
  const inst = await costAtPrice(env, settings, listing.price_minor);
  const cost: ListingCost | null = inst ? {
    system: inst.system,
    first_installment_minor: inst.first_installment_minor,
    condo_iptu_minor: listing.condo_iptu_minor,
    monthly_total_minor: inst.first_installment_minor + (listing.condo_iptu_minor ?? 0),
  } : null;
  return { listing, prices, visits, cost };
}

// ---------------------------------------------------------------- edits
async function update(env: Env, id: string, b: Body): Promise<void> {
  if (!(await first(env, 'SELECT id FROM listings WHERE id = ?', id))) throw notFound('Listing not found');
  const sets: string[] = [];
  const vals: unknown[] = [];
  if ('status' in b) { sets.push('status = ?'); vals.push(oneOf(b, 'status', STATUSES)); }
  if ('notes' in b) { sets.push('notes = ?'); vals.push(str(b, 'notes', { required: false, max: 2000 })); }
  if ('condo_iptu_minor' in b) { sets.push('condo_iptu_minor = ?'); vals.push(int(b, 'condo_iptu_minor', { required: false, min: 0, max: 10_000_000 })); }
  if (!sets.length) return;
  await run(env, `UPDATE listings SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`, ...vals, nowIso(), id);
}

async function addVisit(env: Env, listingId: string, b: Body): Promise<ListingVisit> {
  if (!(await first(env, 'SELECT id FROM listings WHERE id = ?', listingId))) throw notFound('Listing not found');
  const date = str(b, 'date', { max: 10 });
  if (!isValidDate(date)) throw badRequest('date must be YYYY-MM-DD');
  const time = str(b, 'time', { max: 5 });
  if (!TIME.test(time)) throw badRequest('time must be HH:MM');
  const visit: ListingVisit = { id: newId(), listing_id: listingId, date, time, notes: str(b, 'notes', { required: false, max: 1000 }), created_at: nowIso() };
  await run(env, 'INSERT INTO listing_visits (id, listing_id, date, time, notes, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    visit.id, visit.listing_id, visit.date, visit.time, visit.notes, visit.created_at);
  return visit;
}

// ---------------------------------------------------------------- routes
export function register(router: Router): void {
  router.post('/api/listings/ingest', async ({ request, env }) => json(await ingest(env, await readJson(request, 200_000))));

  router.get('/api/listings', async ({ env, url, settings }) => {
    const f = url.searchParams.get('filter') ?? 'all';
    if (!(FILTERS as readonly string[]).includes(f)) throw badRequest(`filter must be one of: ${FILTERS.join(', ')}`);
    const a = url.searchParams.get('area') ?? 'all';
    if (a !== 'all' && !(AREA_KEYS as readonly string[]).includes(a)) throw badRequest(`area must be one of: all, ${AREA_KEYS.join(', ')}`);
    return json(await list(env, settings, f as Filter, a as ListingAreaKey | 'all', new Date()));
  });

  router.get('/api/listings/:id', async ({ env, params, settings }) => json(await detail(env, settings, params.id!, new Date())));

  router.put('/api/listings/:id', async ({ request, env, params, settings }) => {
    await update(env, params.id!, await readJson(request, 10_000));
    return json({ listing: await view(env, settings, params.id!, new Date()) });
  });

  router.post('/api/listings/:id/visits', async ({ request, env, params }) => json({ visit: await addVisit(env, params.id!, await readJson(request, 10_000)) }, 201));

  router.delete('/api/listings/visits/:visitId', async ({ env, params }) => {
    await run(env, 'DELETE FROM listing_visits WHERE id = ?', params.visitId);
    return json({ ok: true });
  });
}

// ---------------------------------------------------------------- visits → TimedItems (Apple Calendar, reminders)
export const provider: TimedItemProvider = {
  module: 'listings',
  async listTimedItems(env, settings) {
    const rows = await all<ListingVisit & { neighbourhood: string; url: string }>(env,
      'SELECT v.*, l.neighbourhood, l.url FROM listing_visits v JOIN listings l ON l.id = v.listing_id');
    return rows.map((v) => {
      const [h, m] = v.time.split(':').map(Number) as [number, number];
      const start = h * 60 + m;
      return makeItem({
        module: 'listings', entityId: v.id, kind: 'listing_visit',
        title: tr(settings, 'listings.visit_title', { neighbourhood: v.neighbourhood }),
        notes: v.url, allDay: false, date: v.date, time: v.time, tz: settings.timezone,
        alertsMinutesBefore: [1440 + start - 540, 120],
        updatedAt: v.created_at,
      });
    });
  },
};
