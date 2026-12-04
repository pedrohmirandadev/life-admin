// Listings core (pure): turn one Chaves na Mão search result into a stored row, and rank / badge the rows.
// No I/O here; the module (listings.ts) does storage and HTTP.
import { LISTINGS, PROFILE_CITY_KEYS, neighbourhoodKey } from '../../shared/listings-config.ts';

export interface ListingInput {
  external_id: string; url: string; title: string; property_type: string; price_minor: number; area_m2: number;
  bedrooms: number | null; bathrooms: number | null; parking: number | null; city: string; state: string;
  neighbourhood: string; image_url: string | null;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() ? v.trim().replace(/\s+/g, ' ').slice(0, max) : null);
const count = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 100 ? v : null);
const PHOTO_PATH = /^[A-Za-z0-9][A-Za-z0-9/_.-]*$/;

/** A result the profile wants, normalized; null for anything else (wrong type, price, area, place or url). */
export function normalizeResult(raw: unknown): ListingInput | null {
  if (!isObj(raw)) return null;
  const id = typeof raw.id === 'number' && Number.isSafeInteger(raw.id) && raw.id > 0 ? String(raw.id) : typeof raw.id === 'string' && /^\d{1,20}$/.test(raw.id) ? raw.id : null;
  if (!id) return null;
  if (raw.transaction !== LISTINGS.transaction) return null;
  const type = text(raw.propertyType, 60);
  if (!type || !type.toLowerCase().includes(LISTINGS.propertyType)) return null;
  const price = raw.priceBRL;
  if (typeof price !== 'number' || !Number.isSafeInteger(price) || price < 1 || price > LISTINGS.maxPriceBRL) return null;
  const area = raw.areaM2;
  if (typeof area !== 'number' || !Number.isFinite(area) || area < LISTINGS.minAreaM2 || area > LISTINGS.maxAreaM2) return null;
  const url = typeof raw.url === 'string' ? raw.url.trim() : '';
  if (!url.startsWith(LISTINGS.urlPrefix) || url.length > 500 || /\s/.test(url)) return null;
  const loc = isObj(raw.location) ? raw.location : {};
  const city = text(loc.city, 80);
  const neighbourhood = text(loc.neighborhood, 80);
  if (!city || !neighbourhood || !PROFILE_CITY_KEYS.has(neighbourhoodKey(city))) return null;
  const photo = typeof raw.imageUrl === 'string' && PHOTO_PATH.test(raw.imageUrl) && !raw.imageUrl.includes('..') && raw.imageUrl.length <= 300 ? raw.imageUrl : null;
  return {
    external_id: id,
    url,
    title: text(raw.title, 200) ?? type,
    property_type: type,
    price_minor: price * 100,
    area_m2: area,
    bedrooms: count(raw.bedrooms),
    bathrooms: count(raw.bathrooms),
    parking: count(raw.parkingSpots),
    city,
    state: text(loc.state, 2) ?? 'SP',
    neighbourhood,
    image_url: photo ? LISTINGS.imageBase + photo : null,
  };
}

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** Price points: full weight at 20% or more below the median, half at the median, 0 at 20% or more above. */
export function pricePoints(perM2: number, med: number | null, weight: number = LISTINGS.weights.price): number {
  if (med === null || med <= 0) return weight / 2;
  const below = (med - perM2) / med;
  return Math.min(weight, Math.max(0, weight / 2 + (below / 0.2) * (weight / 2)));
}

/** More than 60% below the median price per m²: a size or price typo (or a rent price), not a bargain. */
export const isSuspect = (perM2: number, med: number | null): boolean => med !== null && med > 0 && (med - perM2) / med > LISTINGS.suspectBelow;

/** 0–100. A suspect listing gets no price points. */
export function score(p: { perM2: number; med: number | null; parking: number | null; nearMetro: boolean }): number {
  const w = LISTINGS.weights;
  const total = (isSuspect(p.perM2, p.med) ? 0 : pricePoints(p.perM2, p.med)) + (p.parking !== null && p.parking >= 1 ? w.parking : 0) + (p.nearMetro ? w.metro : 0);
  return Math.min(100, Math.round(total));
}

const DAY = 86_400_000;

export const isNew = (firstSeenAt: string, now: Date): boolean => now.getTime() - Date.parse(firstSeenAt) <= LISTINGS.newDays * DAY;

/** Prices in the order they were recorded. CHEAPER = the latest is lower than the one before and recent. */
export function cheaperInfo(prices: { seen_at: string; price_minor: number }[], now: Date): { is_cheaper: boolean; previous_price_minor: number | null } {
  if (prices.length < 2) return { is_cheaper: false, previous_price_minor: null };
  const last = prices[prices.length - 1]!;
  const prev = prices[prices.length - 2]!;
  const recent = now.getTime() - Date.parse(last.seen_at) <= LISTINGS.cheaperDays * DAY;
  return { is_cheaper: last.price_minor < prev.price_minor && recent, previous_price_minor: prev.price_minor };
}
