# House hunting ("Flats for sale") Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A "Flats for sale" screen under House. A **Search now** tap searches Chaves na Mão's official MCP service
from the browser. The Worker stores every result, with price history, and ranks it. Each flat gets a down-payment
check from the House plan, and visits become TimedItems that reach Apple Calendar.

**Architecture:** The browser runs the searches one at a time, within 30 calls per tap, and POSTs each
neighbourhood's batch to `/api/listings/ingest`. The Worker validates and normalizes the batch, upserts it into D1
(migration 0011) and serves a ranked list. House math comes from new helpers in `house.ts`. There's one new module,
`listings`, with a TimedItem provider.

**Tech Stack:** TypeScript, Cloudflare Worker + D1, Next.js static export (client components), `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-04-house-hunting-design.md`

## Global Constraints
- **Money** is integer minor units: `price_minor = priceBRL * 100`, and only when `priceBRL` is a safe integer.
- **Profile:** `venda`, `apartamento`, `maxPrice` 450000 (reais in the request, 45_000_000 minor), `minArea` 50.
- **Calls:** sequential only. Budget **30 calls per tap**. Stop on the first non-2xx or after a 10 s timeout.
  Cool-down: **3 min** after a tap, **10 min** after a refusal (HTTP 429).
- **Pages per neighbourhood** = `min(3, floor(30 / neighbourhoods chosen))`. Stop a neighbourhood early at
  `page >= totalPages`.
- **Badges:** NEW = `first_seen_at` within 7 days. CHEAPER = latest price row < previous row, with the latest row
  within 30 days.
- **Score** 0–100: price 80, parking 10, near metro 10. The median uses `active` + `saved` listings seen within
  60 days, needs at least 5 values, and falls back neighbourhood → area → neutral.
- **Only the `url` the service returns** links to a listing, never a rebuilt one. URLs must start with
  `https://www.chavesnamao.com.br/`.
- **Words:** every screen word comes from `lib/i18n/listings.ts` (en + pt, keys `listings.*`). Server words come
  from `worker/i18n/listings.ts` via `tr()`. `npm run check` includes `check-i18n`.
- **Rendering:** no `dangerouslySetInnerHTML`. External links use `target="_blank" rel="noopener noreferrer"`.
- **Imports:** Worker, lib and tests import with explicit `.ts`. React files import without. Erasable TS only.
- **Commits:** none until the user asks. Each task's checkpoint is `npm test` green.

## Review Focus
1. **A config neighbourhood spelled differently from the service's index** (0 results): show "no results for X"
   and never fail the tap. Test in Task 6.
2. **The same flat returned twice in one tap** (two neighbourhoods, or a neighbourhood and a station): one row.
   `near_station` is kept, and no duplicate price row is added. Test in Task 5.
3. **A flat whose price goes up:** no CHEAPER badge, but the new price row is still recorded. Test in Task 4.
4. **No house goal and no purchase month:** `basis: null`, `down_payment: null`, and the page shows the hint.
   Test in Task 5.
5. **A hidden flat that comes back in a search:** it stays hidden, and `last_seen_at` moves forward. Test in Task 5.

---

### Task 1: Prove the service from a real browser, and find the photo host
No code is kept. This decides two config values.

- [ ] **Step 1:** In the browser pane, open a Chaves na Mão listing URL (from the curl test in the spec) and read
  the `src` of its photos (`javascript_tool`: `[...document.images].map(i=>i.src)`). Record the image host and
  the full photo URL pattern relative to a result's `imageUrl`.
- [ ] **Step 2:** From a page on a different origin (the local dev server once it runs, or any https page in a new
  tab), run a `fetch` POST `tools/call` to `https://www.chavesnamao.com.br/api/mcp/`.
  - **Expected:** 200, JSON body, and `res.headers.get('x-ratelimit-remaining') === null` (header not exposed).
  - Also try `proximity: { target: 'Estação Tatuapé', category: 'metros' }` and `{ target: 'Metrô Tatuapé' }`.
    Record which `target` form returns results.
- [ ] **Step 3:** Write the findings into the spec's "Constraints" section: image host, photo URL rule, station
  target form.

### Task 2: Contract, shared types and config (architect files)

**Files:**
- Modify: `shared/types.ts` (`ModuleName`, `TimedKind`, new `Listing*` types), `CONTRACTS.md` (new "v5 Listings"
  section), `CLAUDE.md` (Decisions + Status lines), `.claude/skills/parallel-build/SKILL.md` (ownership row),
  `components/ui.tsx` (`MODULE_ICON.listings`), `worker/integrations/push.ts` (`itemUrl` case)
- Create: `shared/listings-config.ts`, `.claude/agents/house-hunter.md`
- Test: `tests/listings.test.ts` (config part)

**Interfaces (Produces):**
```ts
// shared/types.ts
export type ModuleName = 'finance' | 'vault' | 'reminders' | 'gifts' | 'upkeep' | 'listings';
// TimedKind += 'listing_visit'
export type ListingAreaKey = 'guarulhos' | 'north' | 'east';
export type ListingStatus = 'active' | 'saved' | 'hidden';
export interface Listing { id: string; source: 'chavesnamao'; external_id: string; url: string; title: string;
  property_type: string; price_minor: Minor; area_m2: number; bedrooms: number | null; bathrooms: number | null;
  parking: number | null; city: string; state: string; neighbourhood: string; area_key: ListingAreaKey;
  near_station: string | null; image_url: string | null; status: ListingStatus; notes: string | null;
  condo_iptu_minor: Minor | null; first_seen_at: string; last_seen_at: string; updated_at: string }
export interface ListingVisit { id: string; listing_id: string; date: ISODate; time: string; notes: string | null; created_at: string }
export interface DownPaymentResult { down_payment_minor: Minor; share: number; ok: boolean; shortfall_minor: Minor }
export interface DownPaymentBasis { month: MonthKey; fund_minor: Minor; fgts_minor: Minor; use_fgts: boolean; closing_rate: number; min_down_share: number }
export interface ListingView extends Listing { price_per_m2_minor: Minor; vs_area: number | null; score: number;
  is_new: boolean; is_cheaper: boolean; previous_price_minor: Minor | null; down_payment: DownPaymentResult | null;
  next_visit: ListingVisit | null }
export interface ListingNeighbourhood { neighbourhood: string; area_key: ListingAreaKey; search_url: string | null; total_results: number | null; searched_at: string }
export interface ListingsResponse { listings: ListingView[]; basis: DownPaymentBasis | null;
  visits: (ListingVisit & { neighbourhood: string })[]; neighbourhoods: ListingNeighbourhood[] }
export interface ListingCost { system: 'sac' | 'price'; first_installment_minor: Minor; condo_iptu_minor: Minor | null; monthly_total_minor: Minor }
export interface ListingDetail { listing: ListingView; prices: { seen_at: string; price_minor: Minor }[]; visits: ListingVisit[]; cost: ListingCost | null }
export interface ListingIngestBody { mode: 'area' | 'station'; area_key: ListingAreaKey; neighbourhood?: string;
  station?: string; search_url?: string; total_results?: number; results: unknown[] }
export interface ListingIngestResult { stored: number; new: number; cheaper: number; dropped: number }
```
`image_url` holds the full photo URL. It's built at ingest from `imageUrl` using the rule from Task 1, and is
null when that rule can't apply.

```ts
// shared/listings-config.ts
export interface ListingArea { key: ListingAreaKey; city: string; state: 'SP'; neighbourhoods: string[] }
export interface ListingStation { name: string; line: 1 | 3; area: ListingAreaKey; target: string }
export const LISTINGS = { transaction: 'venda', propertyType: 'apartamento', maxPriceBRL: 450000, minAreaM2: 50,
  areas: ListingArea[], stations: ListingStation[], weights: { price: 80, parking: 10, metro: 10 },
  budgetPerTap: 30, maxPagesPerNeighbourhood: 3, timeoutMs: 10000, cooldownMin: 3, cooldownAfterRefusalMin: 10,
  newDays: 7, cheaperDays: 30, medianDays: 60, medianMin: 5,
  endpoint: 'https://www.chavesnamao.com.br/api/mcp/', urlPrefix: 'https://www.chavesnamao.com.br/',
  imageBase: <from Task 1> } as const;
export function neighbourhoodKey(name: string): string  // lowercase, accents stripped, spaces collapsed
```
- **Areas** (verbatim from the spec): `guarulhos` = Guarulhos; `north` and `east` = São Paulo. The neighbourhood
  lists are copied from the spec's "Intent".
- **Stations:**
  - **North, Line 1:** Tucuruvi, Parada Inglesa, Jardim São Paulo–Ayrton Senna, Santana, Carandiru.
  - **East, Line 3:** Belém, Tatuapé, Carrão, Penha, Vila Matilde.
  - `target` uses the form found in Task 1.

- [ ] **Step 1: Write the failing tests** in `tests/listings.test.ts`:
  - `config: 26 neighbourhoods, unique keys`: `assert.equal(LISTINGS.areas.flatMap(a => a.neighbourhoods).length, 26)`,
    and a `Set` of `neighbourhoodKey`s has size 26.
  - `config: every station area exists and Guarulhos has none`.
  - `neighbourhoodKey('Jardim  Anália Franco') === 'jardim analia franco'`.
- [ ] **Step 2:** `node --test tests/listings.test.ts`. Expected: FAIL (module not found).
- [ ] **Step 3:** Add the types and config. Add `listings: { icon: 'house', color: 'var(--blue)' }` (pick an
  existing `IconName`) to `MODULE_ICON`. Add `case 'listings': return '/house/listings?visit=' + encodeURIComponent(item.sourceRef.entityId)`
  to `itemUrl`.
  - Also write the CONTRACTS "v5 Listings" section (API, tables, rules, copied from the spec), the CLAUDE.md
    decision + status lines and the ownership row.
  - Then write `.claude/agents/house-hunter.md`, modelled on `watchlist-builder.md`. It owns the house-hunter
    files listed in the spec. From the user's draft it keeps the search profile and the rules "never bypass
    CAPTCHAs, never log in with the user's accounts, stop rather than escalate when a source blocks".
- [ ] **Step 4:** `npm test`. Expected: PASS (whole suite; `tsc` comes in Task 7).

### Task 3: House helpers

**Files:** Modify `worker/modules/house.ts`. Test: `tests/house.test.ts` (append).

**Interfaces (Produces):**
```ts
export function downPaymentCheck(priceMinor: number, b: { fundMinor: number; fgtsMinor: number; useFgts: boolean; closingRate: number; minDownShare: number }): DownPaymentResult
export async function houseBasis(env: Env, settings: Settings): Promise<DownPaymentBasis | null>   // month = plan.purchase_month ?? goal.target_month; null if neither
export async function costAtPrice(env: Env, settings: Settings, priceMinor: number): Promise<{ system: 'sac' | 'price'; first_installment_minor: number } | null>  // null when no month
```
- **`downPaymentCheck`** uses the same rule as `simulateCore`:
  - down = `min(price, max(0, funds − round(price × closingRate)))`
  - ok = `down/price + 1e-9 >= minDownShare`
  - shortfall = `max(0, ceil(price × minDownShare) − down)`
- **`costAtPrice`** reuses `loadPlan`, `houseGoal`, `inputsFor` and `simulateHouse`, and returns the plan system's
  first instalment.

- [ ] **Step 1: Write the failing tests:**
  - `downPaymentCheck ok`: price 45_000_000, fund 10_000_000, fgts 2_000_000, useFgts, closing 0.05, min 0.2 →
    `{ down_payment_minor: 9_750_000, ok: true, shortfall_minor: 0 }`, and `share` ≈ 0.2167.
  - `downPaymentCheck short`: price 50_000_000, fund 10_000_000, fgts 0, closing 0.05 →
    `{ down_payment_minor: 7_500_000, ok: false, shortfall_minor: 2_500_000 }`.
  - `downPaymentCheck fgts unused`: the same as "ok" with `useFgts: false` → down 7_750_000.
  - `houseBasis null without goal and month` (fresh migrated D1).
- [ ] **Step 2:** `node --test tests/house.test.ts`. Expected: the new tests FAIL.
- [ ] **Step 3:** Implement the three exports.
- [ ] **Step 4:** `node --test tests/house.test.ts`. Expected: PASS, and the old house tests are unchanged.

### Task 4: Listings core (pure)

**Files:** Create `worker/modules/listings-core.ts`. Test: `tests/listings.test.ts`.

**Interfaces (Produces):**
```ts
export interface ListingInput { external_id: string; url: string; title: string; property_type: string; price_minor: number;
  area_m2: number; bedrooms: number | null; bathrooms: number | null; parking: number | null; city: string; state: string;
  neighbourhood: string; image_url: string | null }
export function normalizeResult(raw: unknown): ListingInput | null
export function median(values: number[]): number | null
export function pricePoints(perM2: number, med: number | null, weight = 80): number   // null → weight/2
export function score(p: { perM2: number; med: number | null; parking: number | null; nearStation: string | null }): number  // integer 0–100
export function isNew(firstSeenAt: string, now: Date): boolean
export function cheaperInfo(prices: { seen_at: string; price_minor: number }[], now: Date): { is_cheaper: boolean; previous_price_minor: number | null }
```
- **`normalizeResult` returns null when:**
  - the input isn't an object;
  - `transaction !== 'venda'`;
  - the lower-cased `propertyType` doesn't contain `apartamento`;
  - `priceBRL` isn't a safe integer in 1..450000;
  - `areaM2` isn't a number in 50..10000;
  - `url` doesn't start with `urlPrefix`;
  - `location.neighborhood` is missing;
  - `location.city`, by `neighbourhoodKey`, isn't one of the config's cities.
- **`normalizeResult` also:**
  - takes `id` as a digit string or a number, otherwise returns null;
  - keeps optional counts only when they are non-negative integers;
  - builds `image_url` from `imageUrl` only when it matches `^[A-Za-z0-9][A-Za-z0-9/_.-]*$` without `..`;
  - takes `title` trimmed to ≤ 200 characters, otherwise uses `propertyType`.
- **`pricePoints`** = `clamp(40 + ((med − x) / med) / 0.2 × 40, 0, 80)`, scaled to `weight`.

- [ ] **Step 1: Write the failing tests** (fixtures are inline objects shaped like the spec's result fields, with
  made-up values):
  - `normalize keeps a good row`: `price_minor === 39_500_000` for `priceBRL: 395000`.
  - `normalize drops`: one case per rule above (`priceBRL: 395000.5`, `transaction: 'aluguel'`, `areaM2: 49`, a
    foreign url, city `Curitiba`, `imageUrl: '../x.jpg'` → kept with `image_url: null`).
  - `missing parkingSpots → parking null`.
  - `median([5,1,3]) === 3`, `median([1,2,3,4]) === 2.5`, `median([]) === null`.
  - `pricePoints`: at −20% → 80, at the median → 40, at +20% → 0, at −50% → 80, `med null` → 40.
  - `score`: parking 1 + station → `pricePoints + 20`, capped at 100.
  - `isNew`: 6 days → true, 8 days → false.
  - `cheaperInfo`: [100, 90] latest 3 days ago → `{ true, 100 }`; [100, 90] latest 31 days ago → false;
    [90, 100] (price rose) → `{ false, 90 }` (Review Focus 3); one row → `{ false, null }`.
- [ ] **Step 2:** `node --test tests/listings.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `node --test tests/listings.test.ts`. Expected: PASS.

### Task 5: Migration, API and visit provider

**Files:**
- Create: `migrations/0011_listings.sql`, `worker/modules/listings.ts`, `worker/i18n/listings.ts`
- Modify: `worker/index.ts` (register + provider), `worker/core/i18n.ts` (add the module)
- Test: `tests/listings-api.test.ts` (same harness as `tests/watchlist-api.test.ts`: `createD1`,
  `applyMigrations`, a local `Router`)

**Tables:**
- `listings`: the columns of `Listing`. `status` CHECK in (`active`, `saved`, `hidden`), `area_key` CHECK, and
  `UNIQUE(source, external_id)`.
- `listing_prices`: `listing_id`, `seen_at`, `price_minor`, FK with cascade.
- `listing_visits`: FK with cascade.
- `listing_neighbourhoods`: `neighbourhood_key` primary key, `neighbourhood`, `area_key`, `search_url`,
  `total_results`, `searched_at`.

**Interfaces (Produces):**
- `register(router: Router): void` with:
  - `POST /api/listings/ingest` (`readJson(request, 200_000)`, `results.length <= 60`) → `ListingIngestResult`
  - `GET /api/listings?filter=all|new|cheaper|saved|hidden` → `ListingsResponse`. `all` = `active` + `saved`,
    sorted by score desc, then `price_per_m2` asc.
  - `GET /api/listings/:id` → `ListingDetail`
  - `PUT /api/listings/:id` with `{ status?, notes? (≤ 2000), condo_iptu_minor? (0..10_000_000 or null) }` →
    `{ listing: ListingView }`
  - `POST /api/listings/:id/visits` with `{ date, time (HH:MM), notes? }` → 201 `{ visit }`
  - `DELETE /api/listings/visits/:visitId` → `{ ok: true }`
- `provider: TimedItemProvider`, module `listings`:
  - one item per visit, `entityId` = visit id, kind `listing_visit`, `allDay: false`;
  - title `tr(settings, 'listings.visit_title', { neighbourhood })`, notes = the listing url;
  - alerts `[1440 + (startMin − 540), 120]`, where `startMin` = visit hour × 60 + minutes;
  - timezone `settings.timezone`.
- `worker/i18n/listings.ts`: `listings.visit_title` = 'Visit: flat in {neighbourhood}' /
  'Visita: apartamento em {neighbourhood}'.

**Ingest rules:**
- `mode: 'station'` requires a `station` that's in the config.
- Each good row is upserted by `(source, external_id)`:
  - **Insert:** `status 'active'`, `first_seen_at = last_seen_at = now`, plus a price row.
  - **Update:** descriptive fields and `last_seen_at`. `near_station = COALESCE(new, old)`. `area_key` changes only
    in area mode. A price row is added only when the price changed.
  - `status`, `notes` and `condo_iptu_minor` are never touched.
- Area mode with a `search_url` (must start with `urlPrefix`) upserts `listing_neighbourhoods`.

- [ ] **Step 1: Write the failing tests:**
  - `ingest stores, counts new and drops bad rows`: 3 good + 1 bad → `{ stored: 3, new: 3, dropped: 1 }`.
  - `re-ingest at a lower price → cheaper 1, GET filter=cheaper returns it with previous_price_minor`.
  - `same flat in two batches → one row, near_station kept` (Review Focus 2).
  - `hidden stays hidden and last_seen_at moves` (Review Focus 5).
  - `PUT notes/condo/status`. A bad status → 400.
  - `no goal or month → basis null and down_payment null` (Review Focus 4). With a goal (target month 2027-12),
    `down_payment.ok` is computed.
  - `score order`: the cheapest per m² comes first when 5 or more share a neighbourhood.
  - `visit → TimedItem`: `provider.listTimedItems` gives one item, the en title 'Visit: flat in Santana', time
    `'14:00'`, alerts `[1740, 120]`.
  - `station mode with an unknown station → 400`.
  - `detail returns prices and cost`. Cost is null without a purchase month.
- [ ] **Step 2:** `node --test tests/listings-api.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Write the migration, the module and the wiring. `GET` computes medians in the module from one
  `SELECT` of the last 60 days, so there's no per-row query.
- [ ] **Step 4:** `npm test`. Expected: PASS.

### Task 6: Browser search client

**Files:** Create `lib/chavesnamao-client.ts`. Test: `tests/chavesnamao-client.test.ts`.

**Interfaces (Produces):**
```ts
export interface SearchCall { kind: 'area' | 'station'; area_key: ListingAreaKey; neighbourhood?: string; station?: ListingStation; page: number }
export function planCalls(areas: ListingAreaKey[], nearMetro: boolean): SearchCall[]
export function toolArgs(c: SearchCall): Record<string, unknown>
export class SearchStop extends Error { reason: 'refused' | 'failed' | 'timeout' }
export async function callSearch(c: SearchCall, f: typeof fetch): Promise<{ results: unknown[]; totalPages: number; totalResults: number | null; searchUrl: string | null }>
export interface RunSummary { searched: number; total: number; stopped: SearchStop['reason'] | null; stored: number; new: number; cheaper: number; empty: string[] }
export async function runSearch(calls: SearchCall[], deps: { fetch: typeof fetch; ingest: (b: ListingIngestBody) => Promise<ListingIngestResult>; onProgress: (done: number, total: number, label: string) => void }): Promise<RunSummary>
export function cooldownUntil(nowMs: number, stopped: RunSummary['stopped']): number
```
- **`callSearch`:**
  - POSTs `{"jsonrpc":"2.0","id":n,"method":"tools/call","params":{"name":"search_realty_listings","arguments":…}}`
    with `Accept: application/json, text/event-stream`, using an `AbortSignal.timeout(10000)`.
  - Reads a JSON body, or an SSE body by taking the last `data:` line.
  - The JSON-RPC `result.content[0].text` is JSON with `results` and `pagination`.
  - Non-2xx → `SearchStop('refused')` for 429, otherwise `SearchStop('failed')`. An abort → `'timeout'`. A
    JSON-RPC `error` or `result.isError` → `'failed'`.
- **`runSearch`:**
  - Groups the calls by neighbourhood (or station) and skips that group's later pages once `page >= totalPages`.
  - Ingests each group once it ends, partial groups included when stopped.
  - Records neighbourhoods with 0 results in `empty`.
  - On `SearchStop`, it ingests what it has, stops and sets `stopped`.

- [ ] **Step 1: Write the failing tests** (fake `fetch`):
  - `planCalls(['guarulhos','north','east'], false)` → 26 calls, all page 1.
  - `planCalls(['east'], false)` → 8 neighbourhoods × 3 pages = 24 calls.
  - `planCalls(['guarulhos'], true)` → `[]`.
  - `planCalls(['north','east'], true)` → 10 station calls, page 1.
  - `toolArgs` has `maxPrice: 450000`, `minArea: 50`, `state: 'SP'`, the neighbourhood, `page`, and for stations
    `proximity.category === 'metros'`.
  - `totalPages 1 → later pages skipped`, so the fake sees exactly 1 call for that neighbourhood.
  - `429 on call 3 → stopped 'refused', groups 1–2 ingested, no call 4`.
  - `SSE body parsed`.
  - `0 results → name in empty, tap continues` (Review Focus 1).
  - `never more than 30 calls` with a 40-call plan.
  - `cooldownUntil(0, null) === 180000` and `cooldownUntil(0, 'refused') === 600000`.
- [ ] **Step 2:** `node --test tests/chavesnamao-client.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. It's pure apart from the injected `fetch`, and imports `shared/listings-config.ts`.
- [ ] **Step 4:** `node --test tests/chavesnamao-client.test.ts`. Expected: PASS.

### Task 7: Flats page, House row, words and CSP

**Files:**
- Create: `app/house/listings/page.tsx`, `lib/i18n/listings.ts`
- Modify: `lib/i18n/index.ts` (add the module), `app/house/page.tsx` (a "Flats for sale ›" Row, `href="/house/listings"`),
  `lib/i18n/money.ts` (`money.flats_for_sale`), `public/_headers` (`connect-src 'self' https://www.chavesnamao.com.br`;
  `img-src` + the Task 1 host)

**Screen (spec "Screens"):**
- `PageHeader` with back to `/house`.
- `Segmented` area choice: All / Guarulhos / North / East. A near-metro checkbox, hidden when only Guarulhos.
- **Search now** button, disabled during a tap and during the cool-down (`localStorage['la:listings:cooldown']`
  holds an epoch ms), with the progress line.
- A summary toast or card from the `RunSummary`.
- "Upcoming visits" group.
- Filter `Segmented`: All / New / Cheaper / Saved. Then the rows, then "Hidden (n)".
- Per-neighbourhood "See all N on Chaves na Mão ↗" rows from `neighbourhoods`.
- "Listings from Chaves na Mão" footer.
- **Detail** through `showDialog`:
  - photo and facts;
  - "Open on Chaves na Mão ↗";
  - the price history list;
  - the cost line from `ListingDetail.cost` + condo;
  - Save / Hide / Unhide;
  - notes and condo + IPTU through `openForm` (`textarea`, `number` with `inputMode: 'decimal'`);
  - "Schedule visit" through `openForm` (`date`, `time`, `textarea`), and a visit list with delete.
- `?visit=<id>` (from push) opens that visit's listing detail. `useSearchParams` sits inside `<Suspense>`.

- [ ] **Step 1:** Write `lib/i18n/listings.ts` (en + pt, every key the page uses).
- [ ] **Step 2:** Build the page and the House row. Update the CSP.
- [ ] **Step 3:** `node scripts/check-i18n.ts app components`. Expected: no findings.
- [ ] **Step 4:** `npm run check`. Expected: `tsc` clean, i18n clean, all tests PASS.
- [ ] **Step 5:** `npx next build`. Expected: the static export succeeds, including `/house/listings`.

### Task 8: Real tap, then QA
- [ ] **Step 1:** Start the dev server with `preview_start` and open `/house/listings`.
  - Tap **Search now** with "East".
  - Expected: progress, a summary, a ranked list, no console errors, and the photos load under the CSP.
  - Take a screenshot.
- [ ] **Step 2:** Read the top 10 (`get_page_text`) for the user, and check one visit appears in the calendar
  feed (`/calendar/<token>.ics` locally, or `provider` output).
- [ ] **Step 3:** `npm run check` + `npx next build` once more.
- [ ] **Step 4:** Dispatch `qa-guardian` on the branch diff. Fix what it confirms, then re-run Step 3.
