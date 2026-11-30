// Watchlist: films and series to watch / watching / watched, with TMDB posters and BR streaming providers.
// TMDB is called only on search, add and refresh. The token stays in the Worker.

import { json, readJson, str, int, oneOf, badRequest, notFound, HttpError, type Body } from '../core/http.ts';
import { all, first, run, newId, nowIso, getSettings } from '../core/db.ts';
import { todayIn, addDays, isValidDate } from '../core/dates.ts';
import { searchTitles, getDetails, getProviders, TmdbError } from '../integrations/tmdb.ts';
import type { Router } from '../core/router.ts';
import type { Env } from '../env.ts';
import type { WatchItem, WatchProvider, WatchStatus } from '../../shared/types.ts';

const STATUSES: readonly WatchStatus[] = ['want', 'watching', 'watched', 'dropped'];
const MEDIA = ['movie', 'tv'] as const;
const NO_KEY = 'Add the TMDB_API_KEY secret to search TMDB. You can still add titles by name.';

interface Row {
  id: string; tmdb_id: number | null; media: 'movie' | 'tv'; title: string; original_title: string | null; year: number | null;
  poster_path: string | null; genres_json: string; providers_json: string; providers_checked_on: string | null;
  status: WatchStatus; rating: number | null; watched_on: string | null; progress: string | null; notes: string | null;
  added_at: string; updated_at: string;
}

function parseList<T>(s: string): T[] {
  try {
    const v: unknown = JSON.parse(s);
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return [];
  }
}

function toItem(r: Row): WatchItem {
  const { genres_json, providers_json, ...rest } = r;
  return { ...rest, genres: parseList<string>(genres_json), providers: parseList<WatchProvider>(providers_json) };
}

async function load(env: Env, id: string): Promise<WatchItem> {
  const r = await first<Row>(env, 'SELECT * FROM watchlist WHERE id = ?', id);
  if (!r) throw notFound('Title not found');
  return toItem(r);
}

function key(env: Env): string {
  if (!env.TMDB_API_KEY) throw new HttpError(503, NO_KEY);
  return env.TMDB_API_KEY;
}

/** TmdbError → HttpError with its own plain message; anything else becomes a generic 502 (never the raw error). */
async function viaTmdb<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (e) {
    if (e instanceof TmdbError) throw new HttpError(e.status, e.message);
    throw new HttpError(502, 'TMDB is not responding right now');
  }
}

function dateField(b: Body, k: string): string | null {
  const v = b[k];
  if (v === null || v === '') return null;
  if (!isValidDate(v)) throw badRequest(`${k} must be a date (YYYY-MM-DD)`);
  return v;
}

export function register(router: Router, deps: { fetch?: typeof fetch } = {}): void {
  const f = deps.fetch ?? fetch;

  router.get('/api/watchlist', async ({ env, url }) => {
    const s = url.searchParams.get('status');
    if (s !== null && !(STATUSES as readonly string[]).includes(s)) throw badRequest(`status must be one of: ${STATUSES.join(', ')}`);
    const order = s === 'watched' ? 'watched_on DESC, added_at DESC' : 'added_at DESC';
    const rows = s
      ? await all<Row>(env, `SELECT * FROM watchlist WHERE status = ? ORDER BY ${order}`, s)
      : await all<Row>(env, 'SELECT * FROM watchlist ORDER BY added_at DESC');
    return json({ items: rows.map(toItem) });
  });

  router.get('/api/watchlist/search', async ({ env, url, settings }) => {
    const q = (url.searchParams.get('q') ?? '').trim();
    if (q.length < 2 || q.length > 100) throw badRequest('Type 2 to 100 characters to search');
    const token = key(env);
    return json({ results: await viaTmdb(searchTitles(token, q, f, settings.locale)) });
  });

  router.post('/api/watchlist', async ({ request, env, settings }) => {
    const b = await readJson(request, 10_000);
    const media = oneOf(b, 'media', MEDIA);
    const status = oneOf(b, 'status', STATUSES, { required: false }) ?? 'want';
    const tmdbId = int(b, 'tmdb_id', { required: false, min: 1 });
    const id = newId(), now = nowIso();
    let d: Pick<WatchItem, 'title' | 'original_title' | 'year' | 'poster_path' | 'genres' | 'providers'>;
    let checked: string | null = null;
    if (tmdbId !== null) {
      if (await first(env, 'SELECT 1 FROM watchlist WHERE tmdb_id = ? AND media = ?', tmdbId, media)) throw new HttpError(409, 'Already on your list');
      const token = key(env);
      d = await viaTmdb(getDetails(token, media, tmdbId, f, settings.locale));
      checked = todayIn((await getSettings(env)).timezone);
    } else {
      d = {
        title: str(b, 'title', { max: 200 }), original_title: null, poster_path: null, genres: [], providers: [],
        year: int(b, 'year', { required: false, min: 1870, max: 2200 }),
      };
    }
    const watchedOn = status === 'watched' ? todayIn((await getSettings(env)).timezone) : null;
    try {
      await run(env,
        `INSERT INTO watchlist (id, tmdb_id, media, title, original_title, year, poster_path, genres_json, providers_json,
           providers_checked_on, status, watched_on, added_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        id, tmdbId, media, d.title, d.original_title, d.year, d.poster_path, JSON.stringify(d.genres), JSON.stringify(d.providers),
        checked, status, watchedOn, now, now);
    } catch (e) {
      if (/UNIQUE/i.test(String((e as Error)?.message))) throw new HttpError(409, 'Already on your list');
      throw e;
    }
    return json({ item: await load(env, id) }, 201);
  });

  router.put('/api/watchlist/:id', async ({ request, env, params, settings }) => {
    const cur = await load(env, params.id);
    const b = await readJson(request, 10_000);
    const status = oneOf(b, 'status', STATUSES, { required: false }) ?? cur.status;
    const rating = 'rating' in b ? int(b, 'rating', { required: false, min: 1, max: 5 }) : cur.rating;
    let watchedOn = 'watched_on' in b ? dateField(b, 'watched_on') : cur.watched_on;
    const today = todayIn(settings.timezone);
    if (watchedOn && watchedOn > today) throw badRequest("Watched date can't be in the future");
    if (status === 'watched' && !watchedOn) watchedOn = today;
    // Leaving Watched clears the date (the rating stays), unless the caller sent one explicitly.
    if (status !== 'watched' && status !== cur.status && !('watched_on' in b)) watchedOn = null;
    const progress = 'progress' in b ? str(b, 'progress', { required: false, max: 60 }) : cur.progress;
    const notes = 'notes' in b ? str(b, 'notes', { required: false, max: 4000 }) : cur.notes;
    await run(env, 'UPDATE watchlist SET status = ?, rating = ?, watched_on = ?, progress = ?, notes = ?, updated_at = ? WHERE id = ?',
      status, rating, watchedOn, progress, notes, nowIso(), cur.id);
    return json({ item: await load(env, cur.id) });
  });

  router.delete('/api/watchlist/:id', async ({ env, params }) => {
    const cur = await load(env, params.id);
    await run(env, 'DELETE FROM watchlist WHERE id = ?', cur.id);
    return json({ ok: true });
  });

  router.post('/api/watchlist/:id/refresh', async ({ env, params, settings }) => {
    const cur = await load(env, params.id);
    if (cur.tmdb_id === null) throw badRequest('This title was added by name, so there is nothing to refresh');
    const token = key(env);
    const providers = await viaTmdb(getProviders(token, cur.media, cur.tmdb_id, f));
    await run(env, 'UPDATE watchlist SET providers_json = ?, providers_checked_on = ?, updated_at = ? WHERE id = ?',
      JSON.stringify(providers), todayIn(settings.timezone), nowIso(), cur.id);
    return json({ item: await load(env, cur.id) });
  });
}

/** Weekly provider refresh for titles not yet watched. Called from the hourly cron; never throws. */
export async function refreshStaleProviders(env: Env, now: Date, fetchImpl: typeof fetch = fetch, limit = 5): Promise<{ refreshed: number }> {
  try {
    const token = env.TMDB_API_KEY;
    if (!token) return { refreshed: 0 };
    const today = todayIn((await getSettings(env)).timezone, now);
    const cutoff = addDays(today, -7);
    const rows = await all<Pick<Row, 'id' | 'tmdb_id' | 'media'>>(env,
      `SELECT id, tmdb_id, media FROM watchlist
       WHERE status IN ('want', 'watching') AND tmdb_id IS NOT NULL AND (providers_checked_on IS NULL OR providers_checked_on <= ?)
       ORDER BY providers_checked_on IS NOT NULL, providers_checked_on ASC, added_at ASC LIMIT ?`, cutoff, limit);
    let refreshed = 0;
    for (const r of rows) {
      try {
        const providers = await getProviders(token, r.media, r.tmdb_id as number, fetchImpl);
        await run(env, 'UPDATE watchlist SET providers_json = ?, providers_checked_on = ?, updated_at = ? WHERE id = ?',
          JSON.stringify(providers), today, now.toISOString(), r.id);
        refreshed++;
      } catch (e) {
        if (e instanceof TmdbError && e.status === 503) break; // key rejected: every call would fail
        // Stamp as "checked 6 days ago" so it is retried tomorrow and does not starve the other titles.
        try { await run(env, 'UPDATE watchlist SET providers_checked_on = ? WHERE id = ?', addDays(today, -6), r.id); } catch { /* ignore */ }
      }
    }
    return { refreshed };
  } catch {
    return { refreshed: 0 };
  }
}
