// House hunting search profile (v5). Used by the browser search client and by the Worker's ingest validation.
// Edit the areas and neighbourhoods here; the app has no profile editor yet.
import type { ListingAreaKey } from './types.ts';

export interface ListingArea { key: ListingAreaKey; city: string; state: 'SP'; neighbourhoods: string[] }

const AREAS: ListingArea[] = [
  {
    key: 'guarulhos', city: 'Guarulhos', state: 'SP',
    neighbourhoods: ['Centro', 'Vila Galvão', 'Jardim Maia', 'Macedo', 'Vila Augusta', 'Gopoúva', 'Picanço', 'Vila Rosália', 'Jardim Zaira'],
  },
  {
    key: 'north', city: 'São Paulo', state: 'SP',
    neighbourhoods: ['Santana', 'Tucuruvi', 'Parada Inglesa', 'Jardim São Paulo', 'Mandaqui', 'Água Fria', 'Vila Guilherme', 'Casa Verde', 'Lauzane Paulista'],
  },
  {
    key: 'east', city: 'São Paulo', state: 'SP',
    neighbourhoods: ['Tatuapé', 'Penha', 'Vila Formosa', 'Jardim Anália Franco', 'Carrão', 'Vila Matilde', 'Mooca', 'Vila Carrão'],
  },
];

export const LISTINGS = {
  source: 'chavesnamao',
  endpoint: 'https://www.chavesnamao.com.br/api/mcp/',
  urlPrefix: 'https://www.chavesnamao.com.br/',
  /** Photo url = imageBase + the result's relative `imageUrl`. */
  imageBase: 'https://www.chavesnamao.com.br/imn/0640x0450/N/40/imoveis/',
  transaction: 'venda',
  propertyType: 'apartamento',
  maxPriceBRL: 450000,
  minAreaM2: 50,
  /** Larger is a typo on the listing (real tap: "4545 m²" for R$ 260k); a 400 m² flat under R$ 450k does not exist here. */
  maxAreaM2: 400,
  areas: AREAS,
  /**
   * Neighbourhoods next to a Line 1 (Blue) or Line 3 (Red) metro station. The service's `proximity` search does not
   * filter (checked 2026-12-04), so "near metro" is decided by neighbourhood.
   */
  metroNeighbourhoods: ['Santana', 'Tucuruvi', 'Parada Inglesa', 'Jardim São Paulo', 'Tatuapé', 'Carrão', 'Vila Carrão', 'Penha', 'Vila Matilde', 'Mooca'],
  weights: { price: 80, parking: 10, metro: 10 },
  budgetPerTap: 30,
  maxPagesPerNeighbourhood: 3,
  timeoutMs: 10_000,
  cooldownMin: 3,
  cooldownAfterRefusalMin: 10,
  newDays: 7,
  cheaperDays: 30,
  medianDays: 60,
  medianMin: 5,
  /** More than this share below the median price per m² is a typo or a rent price (real tap: R$ 4.000 for 83 m²). */
  suspectBelow: 0.6,
} as const;

/** Lowercase, accents stripped, spaces collapsed: "Jardim  Anália Franco" → "jardim analia franco". */
export function neighbourhoodKey(name: string): string {
  return name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

const METRO_KEYS = new Set(LISTINGS.metroNeighbourhoods.map(neighbourhoodKey));
export const isMetroNeighbourhood = (name: string): boolean => METRO_KEYS.has(neighbourhoodKey(name));

const AREA_BY_PLACE: ReadonlyMap<string, ListingAreaKey> = new Map(
  AREAS.flatMap((a) => a.neighbourhoods.map((n) => [`${neighbourhoodKey(a.city)}|${neighbourhoodKey(n)}`, a.key] as const)),
);

/**
 * The profile area a flat belongs to, by its own city and neighbourhood; null when it is in none of them.
 * Chaves na Mão's neighbourhood filter is a loose match ("Carrão" also returns Vila Carrão, "Jardim Anália Franco"
 * returned Vila Cardoso Franco), so the batch's area cannot be trusted for every flat in it.
 */
export function areaOf(city: string, neighbourhood: string): ListingAreaKey | null {
  return AREA_BY_PLACE.get(`${neighbourhoodKey(city)}|${neighbourhoodKey(neighbourhood)}`) ?? null;
}

/** The cities the profile searches (keys), for ingest validation. */
export const PROFILE_CITY_KEYS: ReadonlySet<string> = new Set(AREAS.map((a) => neighbourhoodKey(a.city)));

/** The small (128×90) version of a Chaves na Mão photo url; other urls are returned unchanged. */
export function thumbUrl(url: string): string {
  return url.startsWith(LISTINGS.imageBase) ? url.replace('/imn/0640x0450/', '/imn/0128x0090/') : url;
}
