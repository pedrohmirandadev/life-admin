// TMDB client (search, details, BR streaming providers). The token is only ever sent in the
// Authorization header; it never appears in an error message or a log line.
import type { TmdbSearchResult, WatchItem, WatchProvider } from '../../shared/types.ts';

const BASE = 'https://api.themoviedb.org/3';
const TIMEOUT_MS = 8000;
const PROVIDER_TYPES = ['flatrate', 'free', 'ads', 'rent', 'buy'] as const;

export class TmdbError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'TmdbError';
    this.status = status;
  }
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);
// Text language follows settings.locale. The providers region stays BR on purpose (product decision: the user lives in Brazil).
const lang = (l: string): string => (/^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(l) ? l : 'pt-BR');
const imagePath = (v: unknown): string | null => (typeof v === 'string' && /^\/[A-Za-z0-9._-]+$/.test(v) ? v : null);

async function tmdbGet(token: string, path: string, fetchImpl: typeof fetch): Promise<Obj> {
  let res: Response;
  try {
    res = await fetchImpl(BASE + path, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new TmdbError(502, 'TMDB is not responding right now');
  }
  if (res.status === 401) throw new TmdbError(503, 'TMDB rejected the API key');
  if (!res.ok) throw new TmdbError(502, 'TMDB is not responding right now');
  try {
    const data: unknown = await res.json();
    if (isObj(data)) return data;
  } catch { /* fall through */ }
  throw new TmdbError(502, 'TMDB is not responding right now');
}

const yearOf = (d: unknown): number | null => {
  const m = typeof d === 'string' ? /^(\d{4})/.exec(d) : null;
  return m ? Number(m[1]) : null;
};

export async function searchTitles(token: string, q: string, fetchImpl: typeof fetch = fetch, language = 'pt-BR'): Promise<TmdbSearchResult[]> {
  const data = await tmdbGet(token, `/search/multi?query=${encodeURIComponent(q)}&language=${lang(language)}&include_adult=false&page=1`, fetchImpl);
  const rows = Array.isArray(data.results) ? data.results : [];
  const out: TmdbSearchResult[] = [];
  for (const r of rows) {
    if (!isObj(r) || (r.media_type !== 'movie' && r.media_type !== 'tv')) continue;
    const id = r.id;
    const title = text(r.title) ?? text(r.name);
    if (typeof id !== 'number' || !title) continue;
    out.push({
      tmdb_id: id,
      media: r.media_type,
      title,
      original_title: text(r.original_title) ?? text(r.original_name),
      year: yearOf(r.release_date ?? r.first_air_date),
      poster_path: imagePath(r.poster_path),
      overview: text(r.overview),
    });
    if (out.length >= 20) break;
  }
  return out;
}

function brProviders(watch: unknown): WatchProvider[] {
  const br = isObj(watch) && isObj(watch.results) && isObj(watch.results.BR) ? watch.results.BR : null;
  if (!br) return [];
  const seen = new Set<number>();
  const out: WatchProvider[] = [];
  for (const type of PROVIDER_TYPES) {
    const list = br[type];
    if (!Array.isArray(list)) continue;
    for (const p of list) {
      if (!isObj(p) || typeof p.provider_id !== 'number' || seen.has(p.provider_id)) continue;
      const name = text(p.provider_name);
      if (!name) continue;
      seen.add(p.provider_id);
      out.push({ id: p.provider_id, name, logo_path: imagePath(p.logo_path), type });
    }
  }
  return out;
}

export async function getDetails(
  token: string, media: 'movie' | 'tv', tmdbId: number, fetchImpl: typeof fetch = fetch, language = 'pt-BR',
): Promise<Pick<WatchItem, 'title' | 'original_title' | 'year' | 'poster_path' | 'genres' | 'providers'>> {
  const d = await tmdbGet(token, `/${media}/${tmdbId}?language=${lang(language)}&append_to_response=watch/providers`, fetchImpl);
  const title = text(d.title) ?? text(d.name);
  if (!title) throw new TmdbError(502, 'TMDB is not responding right now');
  const genres = Array.isArray(d.genres) ? d.genres.map((g) => (isObj(g) ? text(g.name) : null)).filter((g): g is string => !!g) : [];
  return {
    title,
    original_title: text(d.original_title) ?? text(d.original_name),
    year: yearOf(d.release_date ?? d.first_air_date),
    poster_path: imagePath(d.poster_path),
    genres,
    providers: brProviders(d['watch/providers']),
  };
}

export async function getProviders(token: string, media: 'movie' | 'tv', tmdbId: number, fetchImpl: typeof fetch = fetch): Promise<WatchProvider[]> {
  return brProviders(await tmdbGet(token, `/${media}/${tmdbId}/watch/providers`, fetchImpl));
}
