// Listings (house hunting): search profile config and the pure core (normalize, median, score, badges).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LISTINGS, neighbourhoodKey, isMetroNeighbourhood, thumbUrl } from '../shared/listings-config.ts';

test('config: 26 neighbourhoods with unique keys', () => {
  const all = LISTINGS.areas.flatMap((a) => a.neighbourhoods);
  assert.equal(all.length, 26);
  assert.equal(new Set(all.map(neighbourhoodKey)).size, 26);
});

test('config: three areas, Guarulhos and São Paulo, profile values from the spec', () => {
  assert.deepEqual(LISTINGS.areas.map((a) => a.key), ['guarulhos', 'north', 'east']);
  assert.equal(LISTINGS.areas[0]!.city, 'Guarulhos');
  assert.equal(LISTINGS.areas[1]!.city, 'São Paulo');
  assert.equal(LISTINGS.maxPriceBRL, 450000);
  assert.equal(LISTINGS.minAreaM2, 50);
  assert.equal(LISTINGS.budgetPerTap, 30);
});

test('config: metro neighbourhoods are listed ones, none in Guarulhos', () => {
  const north = LISTINGS.areas.find((a) => a.key === 'north')!.neighbourhoods.map(neighbourhoodKey);
  const east = LISTINGS.areas.find((a) => a.key === 'east')!.neighbourhoods.map(neighbourhoodKey);
  const guarulhos = LISTINGS.areas.find((a) => a.key === 'guarulhos')!.neighbourhoods.map(neighbourhoodKey);
  for (const n of LISTINGS.metroNeighbourhoods) {
    const k = neighbourhoodKey(n);
    assert.ok(north.includes(k) || east.includes(k), `${n} is not a listed North/East neighbourhood`);
    assert.ok(!guarulhos.includes(k));
  }
  assert.equal(isMetroNeighbourhood('TATUAPÉ'), true);
  assert.equal(isMetroNeighbourhood('Vila Formosa'), false);
});

test('neighbourhoodKey folds case, accents and spaces', () => {
  assert.equal(neighbourhoodKey('Jardim  Anália Franco'), 'jardim analia franco');
  assert.equal(neighbourhoodKey(' Água Fria '), 'agua fria');
});

test('thumbUrl swaps the size segment of a Chaves na Mão photo url', () => {
  const big = 'https://www.chavesnamao.com.br/imn/0640x0450/N/40/imoveis/1/2/a-1.jpg';
  assert.equal(thumbUrl(big), 'https://www.chavesnamao.com.br/imn/0128x0090/N/40/imoveis/1/2/a-1.jpg');
  assert.equal(thumbUrl('https://elsewhere.test/x.jpg'), 'https://elsewhere.test/x.jpg');
});

// ---- core (worker/modules/listings-core.ts)
import { normalizeResult, median, pricePoints, score, isNew, cheaperInfo, isSuspect } from '../worker/modules/listings-core.ts';

const good = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: '22399397',
  title: 'Apartamento',
  url: 'https://www.chavesnamao.com.br/imovel/apartamento-a-venda-sp-sao-paulo-santana-RS395000/id-22399397/',
  transaction: 'venda',
  propertyType: 'Apartamento',
  priceBRL: 395000,
  location: { city: 'São Paulo', state: 'SP', neighborhood: 'Santana' },
  bedrooms: 3,
  bathrooms: 1,
  parkingSpots: 1,
  areaM2: 78,
  imageUrl: '157364/22399397/sp-sao-paulo-santana-apartamento-a-venda-3-quartos-6ad1f674-1.jpg',
  ...over,
});

test('normalize keeps a good row in minor units with a full photo url', () => {
  const r = normalizeResult(good())!;
  assert.equal(r.external_id, '22399397');
  assert.equal(r.price_minor, 39_500_000);
  assert.equal(r.area_m2, 78);
  assert.equal(r.parking, 1);
  assert.equal(r.neighbourhood, 'Santana');
  assert.equal(r.city, 'São Paulo');
  assert.equal(r.image_url, 'https://www.chavesnamao.com.br/imn/0640x0450/N/40/imoveis/157364/22399397/sp-sao-paulo-santana-apartamento-a-venda-3-quartos-6ad1f674-1.jpg');
});

test('normalize accepts a numeric id and Guarulhos', () => {
  const r = normalizeResult(good({ id: 123, location: { city: 'Guarulhos', state: 'SP', neighborhood: 'Vila Galvão' } }))!;
  assert.equal(r.external_id, '123');
  assert.equal(r.city, 'Guarulhos');
});

test('normalize drops rows outside the profile or malformed', () => {
  assert.equal(normalizeResult(null), null);
  assert.equal(normalizeResult('x'), null);
  assert.equal(normalizeResult(good({ priceBRL: 395000.5 })), null);
  assert.equal(normalizeResult(good({ priceBRL: 450001 })), null);
  assert.equal(normalizeResult(good({ priceBRL: 0 })), null);
  assert.equal(normalizeResult(good({ transaction: 'aluguel' })), null);
  assert.equal(normalizeResult(good({ propertyType: 'Casa' })), null);
  assert.equal(normalizeResult(good({ areaM2: 49 })), null);
  assert.equal(normalizeResult(good({ url: 'https://evil.test/imovel/1' })), null);
  assert.equal(normalizeResult(good({ location: { city: 'Curitiba', state: 'PR', neighborhood: 'Batel' } })), null);
  assert.equal(normalizeResult(good({ location: { city: 'São Paulo', state: 'SP' } })), null);
  assert.equal(normalizeResult(good({ id: 'abc' })), null);
});

test('normalizeResult: drops impossible sizes (typos like 4545 m² for a R$ 260k flat), keeps 400 m²', () => {
  assert.equal(LISTINGS.maxAreaM2, 400);
  assert.equal(normalizeResult(good({ areaM2: 4545 })), null);
  assert.equal(normalizeResult(good({ areaM2: 3000 })), null);
  assert.equal(normalizeResult(good({ areaM2: 401 })), null);
  assert.equal(normalizeResult(good({ areaM2: 400 }))?.area_m2, 400);
});

test('normalize keeps a row with a bad photo path, without the photo', () => {
  assert.equal(normalizeResult(good({ imageUrl: '../x.jpg' }))!.image_url, null);
  assert.equal(normalizeResult(good({ imageUrl: '//evil.test/x.jpg' }))!.image_url, null);
  assert.equal(normalizeResult(good({ imageUrl: undefined }))!.image_url, null);
});

test('normalize: missing or bad counts become null, long titles are cut', () => {
  const r = normalizeResult(good({ parkingSpots: undefined, bedrooms: -1, bathrooms: 1.5, title: 'x'.repeat(300) }))!;
  assert.equal(r.parking, null);
  assert.equal(r.bedrooms, null);
  assert.equal(r.bathrooms, null);
  assert.equal(r.title.length, 200);
  assert.equal(normalizeResult(good({ title: '  ' }))!.title, 'Apartamento');
});

test('median', () => {
  assert.equal(median([5, 1, 3]), 3);
  assert.equal(median([1, 2, 3, 4]), 2.5);
  assert.equal(median([]), null);
});

test('pricePoints: 80 at 20% below, 40 at the median, 0 at 20% above, neutral without a median', () => {
  assert.equal(pricePoints(8000, 10000), 80);
  assert.equal(pricePoints(10000, 10000), 40);
  assert.equal(pricePoints(12000, 10000), 0);
  assert.equal(pricePoints(5000, 10000), 80);
  assert.equal(pricePoints(9000, 10000), 60);
  assert.equal(pricePoints(9000, null), 40);
});

test('score adds parking and metro, capped at 100, integer', () => {
  assert.equal(score({ perM2: 9000, med: 10000, parking: 1, nearMetro: true }), 80);
  assert.equal(score({ perM2: 9000, med: 10000, parking: 0, nearMetro: false }), 60);
  assert.equal(score({ perM2: 9000, med: 10000, parking: null, nearMetro: true }), 70);
  assert.equal(score({ perM2: 7000, med: 10000, parking: 2, nearMetro: true }), 100);
  assert.equal(score({ perM2: 9100, med: 10000, parking: 0, nearMetro: false }), 58);
});

const daysAgo = (n: number, now: Date): string => new Date(now.getTime() - n * 86400000).toISOString();

test('isNew within 7 days', () => {
  const now = new Date('2026-12-04T12:00:00Z');
  assert.equal(isNew(daysAgo(6, now), now), true);
  assert.equal(isNew(daysAgo(8, now), now), false);
});

test('cheaperInfo: a recent drop counts, an old drop or a rise does not', () => {
  const now = new Date('2026-12-04T12:00:00Z');
  assert.deepEqual(cheaperInfo([{ seen_at: daysAgo(20, now), price_minor: 100 }, { seen_at: daysAgo(3, now), price_minor: 90 }], now), { is_cheaper: true, previous_price_minor: 100 });
  assert.deepEqual(cheaperInfo([{ seen_at: daysAgo(60, now), price_minor: 100 }, { seen_at: daysAgo(31, now), price_minor: 90 }], now), { is_cheaper: false, previous_price_minor: 100 });
  assert.deepEqual(cheaperInfo([{ seen_at: daysAgo(20, now), price_minor: 90 }, { seen_at: daysAgo(3, now), price_minor: 100 }], now), { is_cheaper: false, previous_price_minor: 90 });
  assert.deepEqual(cheaperInfo([{ seen_at: daysAgo(3, now), price_minor: 100 }], now), { is_cheaper: false, previous_price_minor: null });
});

test('isSuspect: more than 60% below the median is a typo or a rent price, not a bargain (real tap: R$ 4.000 for 83 m²)', () => {
  assert.equal(LISTINGS.suspectBelow, 0.6);
  assert.equal(isSuspect(4800, 520000), true);
  assert.equal(isSuspect(39999, 100000), true);
  assert.equal(isSuspect(40000, 100000), false);
  assert.equal(isSuspect(10, null), false);
});

test('score: a suspect listing gets no price points', () => {
  assert.equal(score({ perM2: 4800, med: 520000, parking: 1, nearMetro: true }), 20);
  assert.equal(score({ perM2: 40000, med: 100000, parking: 1, nearMetro: true }), 100);
});
