# House hunting ("Flats for sale"): design

Status: approved by the user · 2026-12-04 ("just implement it")

**Decision on storing listings:** the user chose to keep every listing that their searches return, with price
history, and not to ask Chaves na Mão first. They were told that Chaves na Mão's terms forbid automated scripts that
collect data, even for personal use, and that the likely consequence is the app's searches being blocked. If that
happens, the fallback is "keep only saved listings", which is a small change.

## Intent
The user plans to buy a flat at the end of 2027 (house fund goal: R$ 100,000 by 2027-12, plus FGTS). They want a
quick way to see the best flats for sale in three areas, ranked mostly by price per m² against the neighbourhood,
with what is new or cheaper since last time. They also want to know whether their fund covers the down payment,
save the good ones with a link back to the listing, and put visits in Apple Calendar.

Search profile:
- Flats for sale, ≥ 50 m², ≤ R$ 450,000.
- **Guarulhos (near Centro):** Centro, Vila Galvão, Jardim Maia, Macedo, Vila Augusta, Gopoúva, Picanço, Vila Rosália,
  Jardim Zaira.
- **São Paulo, North zone:** Santana, Tucuruvi, Parada Inglesa, Jardim São Paulo, Mandaqui, Água Fria, Vila Guilherme,
  Casa Verde, Lauzane Paulista.
- **São Paulo, East zone:** Tatuapé, Penha, Vila Formosa, Jardim Anália Franco, Carrão, Vila Matilde, Mooca,
  Vila Carrão.

## Approaches (how the listings get into the app)
Checked on 2026-12-04, one or two requests per site, no logins.

| Option | Outcome |
|---|---|
| Scrape QuintoAndar / ZAP (their JSON endpoints, or Playwright) | **Rejected.** QuintoAndar's terms forbid web scraping. ZAP blocks every automated request at Cloudflare, even robots.txt. |
| Other portals | **Rejected.** VivaReal, OLX, Imovelweb and Loft block automated requests. Lopes' terms forbid automated extraction and building a database. Netimóveis' robots.txt disallows filtered searches. Mercado Livre's API needs a login and has about 900 flats in all of Brazil. |
| Saved-search e-mail alerts read from Gmail (Apps Script, Email Routing or IMAP) | **Rejected by the user**, who doesn't want more e-mail. |
| Daily automatic job on Chaves na Mão's official agent service | **Rejected.** Their terms forbid automated data collection, even for personal use. Running it at random times would only disguise the automation. Can be revisited only with written permission from Chaves na Mão. |
| **"Search now": searches the user starts, through Chaves na Mão's official, no-login MCP service** | **Chosen.** Their site guide (llms.txt) tells agents to use this service for listing searches, and their robots.txt content signals allow AI input. A person starts every search. |

## Goals
1. **Search now:** one tap searches the chosen areas' neighbourhoods on Chaves na Mão and shows a ranked list.
2. **Everything the search returns is saved,** with the listing link. That's the title, price, m², bedrooms,
   bathrooms, parking, city, neighbourhood and photo path. Price history is kept per listing.
   *Ruling after the final review (2026-12-04):* a flat outside every configured neighbourhood is dropped, and a
   flat's area comes from its own neighbourhood, because the service's neighbourhood filter is a loose match
   (see CONTRACTS.md v5). Sizes over 400 m² are dropped as typos.
3. **Badges:** NEW (first seen in the last 7 days) and CHEAPER (its price dropped in the last 30 days; shows
   "was … now …"). The detail sheet shows "last seen <date>". There is no "maybe sold" badge, because a tap only
   sees part of each neighbourhood (see Constraints), so a missing listing says nothing.
4. **Down-payment check** for every listing, using the existing House plan at the purchase month.
5. **Save / hide**, notes, and a condo + IPTU field per listing (the search doesn't return it).
6. **Schedule visit** (date + time) → a `TimedItem` → Apple Calendar through the existing feed, with alerts.
7. English + Português, light/dark and the iOS look, like every other screen.

## Non-goals
- No scheduled, background or Cron searches, and no daily summary push. Every search starts with a tap.
- No other sources. The app never opens listing pages itself.
- Photos are not copied (no R2). They are shown from Chaves na Mão's own image host.
- No editing of the search profile in the app (v1: config file).
- No contacting sellers or agents from the app.

## Anti-goals (a failure even if it works)
- Any request to Chaves na Mão that the user didn't start with a tap.
- Pushing past their rate limit, or retry loops.
- Rebuilding or shortening their listing URLs. Always use the `url` the service returns.

## Constraints
- **R$ 0** on the Cloudflare free plan (see `free-deploy`). D1 use is tiny (hundreds of rows a week).
- **Their service, as observed on 2026-12-04:**
  - Endpoint `POST https://www.chavesnamao.com.br/api/mcp/`, MCP streamable HTTP, stateless: `tools/call` works
    without `initialize`. No auth. CORS `Access-Control-Allow-Origin: *`.
  - The CORS preflight (`OPTIONS`) returns 204 and allows `Content-Type`.
  - Rate limit: the `x-ratelimit-remaining` header read 59 after one call, so about 60 per window. The window
    length isn't documented. The header is **not** listed in `Access-Control-Expose-Headers`, so **a browser
    can't read it**. The client relies on the HTTP status instead.
  - **Volume:** each reply has `pagination` {page, pageSize, totalResults, totalPages}. With this profile, Santana
    has 1,051 matching flats (71 pages) and Tatuapé 466 (32 pages). Results come in the service's own order, and
    there is no sort parameter. **A tap can only ever see a sample of each neighbourhood** (their first pages),
    not the whole market. Each reply also has a `searchUrl` linking to the full results on their site.
  - Tool `search_realty_listings` takes `filters` {transaction, propertyType, city, state, neighborhood, minPrice,
    maxPrice (whole reais), minArea, …}, optional `proximity` {target, category: 'metros' | …}, `page` (1–20) and
    `pageSize` (fixed 15).
  - Each result has `id`, `title`, `url`, `transaction`, `propertyType`, `priceBRL` (whole reais), `location`
    {city, state, neighborhood}, `bedrooms`, `bathrooms`, `parkingSpots` (sometimes missing), `areaM2` and
    `imageUrl` (a relative path).
  - Results have **no** condo/IPTU, coordinates, address or publish date.
- **Checked from a real browser (2026-12-04):**
  - A POST from another origin works and returns JSON. `x-ratelimit-remaining` reads as null.
  - **Photos** are at `https://www.chavesnamao.com.br/imn/0640x0450/N/40/imoveis/<imageUrl>` (thumbnail size
    `0128x0090`).
  - **The `proximity` metro search does not filter:** "Estação Tatuapé", "Metrô Tatuapé" and "Tatuapé" all return
    the same 58,922 São Paulo flats. So **near metro** is decided by neighbourhood, using
    `LISTINGS.metroNeighbourhoods`: Santana, Tucuruvi, Parada Inglesa, Jardim São Paulo, Tatuapé, Carrão,
    Vila Carrão, Penha, Vila Matilde and Mooca, each next to a Line 1 or Line 3 station. The toggle filters the
    list, and there are no station searches. This replaces the station search mode described below.
- This is an undocumented, versioned interface (server 4.7.2). It can change at any time, so parsing must be
  tolerant and the UI must degrade gracefully.
- CLAUDE.md non-negotiables apply:
  - Money is integer minor units (`priceBRL × 100`, with a whole-number check).
  - Visits are `TimedItem`s.
  - Timezone and language come from settings.
  - No `dangerouslySetInnerHTML`.
  - Tests first.
  - `npm run check` must pass.

## Design

### Where the search runs: in the browser, on the user's device
The PWA calls Chaves na Mão's service directly, which CORS allows. Each search is then a request from the user's
own phone and connection, started by the user. The browser sends each result batch to the Worker, which validates,
normalizes, stores and ranks it. All parsing and ranking lives in the Worker, in tested TypeScript.

Calling from the Worker instead was rejected for two reasons. It moves the requests off the user's device. And it's
untested from Cloudflare's network, so it might be blocked; the call worked from the user's Mac.

### Search profile (config)
`shared/listings-config.ts` holds the profile and is imported by both the app and the Worker:
- Price cap, minimum area, property type `apartamento`, transaction `venda`.
- The three areas, each with `key` (`guarulhos` | `north` | `east`), city, state `SP` and its neighbourhood names.
- **Stations for the near-metro mode** (my call). Only stations in or next to the listed neighbourhoods, each
  tagged with its area, so the area chips also filter stations:
  - **North, Line 1:** Tucuruvi, Parada Inglesa, Jardim São Paulo–Ayrton Senna, Santana, Carandiru.
  - **East, Line 3:** Belém, Tatuapé, Carrão, Penha, Vila Matilde.
  - **Guarulhos:** has no metro, so near-metro is turned off when only Guarulhos is chosen.
- Score weights.

*(Superseded: there are no station searches, and off-list flats are dropped; see Goal 2.)*
A station search can return flats from neighbourhoods not on the list (e.g. Belém, Artur Alvim). These are kept,
under their own neighbourhood name and the station's area. Their price-per-m² comparison uses the area median until
that neighbourhood has 5 listings (my call).

A neighbourhood name that returns nothing is reported in the results ("no results for Gopoúva"), never as an error.

### A tap, step by step
1. **Choose what to search.** The user picks area chips (All · Guarulhos · North · East) and, optionally,
   **Near metro 1/3**.
2. **Run the searches.** The client runs them **one at a time, never in parallel**:
   - **Budget: 30 calls per tap** (my call; half of the observed limit of about 60).
   - **Area mode:** the pages per neighbourhood are `min(3, floor(30 / neighbourhoods chosen))`. "All" (26
     neighbourhoods) gets page 1 of each. One area (8–9 neighbourhoods) gets pages 1–3 of each. Picking fewer
     areas sees deeper into each. A neighbourhood stops early when `page = totalPages`.
   - **Near-metro mode:** one search per chosen station, page 1, with
     `proximity: { target: <station>, category: 'metros' }` plus the same filters.
   - **Stopping:** the tap stops at the first non-2xx reply (429 included) or at a 10 s timeout. The screen then
     says, for example, "Searched 18 of 26 neighbourhoods. Chaves na Mão asked us to slow down. Try again in a few
     minutes."
   - **Cool-down:** 3 minutes after a full tap and 10 minutes after a 429 (my call, since the window length is
     unknown). The button shows the time left. The cool-down is kept in `localStorage`.
   - **First build task:** confirm all of this from a real browser (the browser preview), not only curl.
3. **Store each batch.** After each neighbourhood or station, the client POSTs that batch to the Worker (below).
   Progress shows as "Searching Tatuapé… 12/26".
4. **Show the list.** When the tap finishes, the client reloads the ranked list.

The client sends `Accept: application/json, text/event-stream` and handles both reply types. It lives in
`lib/chavesnamao-client.ts`, is pure apart from the injected `fetch`, and has unit tests.

### Storage: `migrations/0011_listings.sql`
**`listings`**, one row per listing, keyed by source and the listing's id on that source:

| Column | Notes |
|---|---|
| `id` | `cnm:<external id>` |
| `source` | `'chavesnamao'` |
| `external_id` | `UNIQUE(source, external_id)` |
| `url` | the `url` the service returns, unchanged |
| `title`, `property_type` | |
| `price_minor` | |
| `area_m2` | REAL |
| `bedrooms`, `bathrooms`, `parking` | nullable |
| `city`, `state`, `neighbourhood` | |
| `area_key` | `guarulhos` / `north` / `east` |
| `near_station` | nullable; set when found by a station search, kept afterwards |
| `image_url` | full photo URL built at ingest from the result's `imageUrl`; null if it can't be built |
| `status` | `active` / `saved` / `hidden` |
| `notes` | |
| `condo_iptu_minor` | monthly, typed in by the user |
| `first_seen_at`, `last_seen_at`, `updated_at` | |

**Other tables:**
- `listing_prices`: `listing_id`, `seen_on`, `price_minor`. A row is added only when the price differs from the
  latest one.
- `listing_visits`: `id`, `listing_id`, `date`, `time`, `notes`, `created_at`.
- `listing_neighbourhoods`: `neighbourhood_key` (primary key), `neighbourhood`, `area_key`, `search_url`,
  `total_results`, `searched_at`. Filled by area-mode ingests; it feeds the "See all N on Chaves na Mão" links.
- Foreign keys cascade. There's no delete endpoint in v1 (Hide is enough, and the rows are tiny).

**Rules:**
- Search results never change `status`, `notes` or `condo_iptu_minor`. A hidden listing stays hidden.
- **NEW** = `first_seen_at` within the last 7 days.
- **CHEAPER** = the latest `listing_prices` row is lower than the one before it, and was recorded in the last
  30 days.
- Both are time windows (my call), so they don't depend on which areas the last tap covered.

### API (module `listings`, all behind the normal session cookie)
- `POST /api/listings/ingest`
  - Body: `{ mode: 'area' | 'station', area_key, neighbourhood?, station?, results: unknown[] }`, at most 200 KB.
  - Validates each result and drops bad rows (wrong transaction or type, non-integer price, over the cap, under
    the minimum area). Upserts the good ones.
  - Returns `{ stored, new, cheaper, dropped }`.
- `GET /api/listings/:id` returns the detail: the listing, its price history, its visits and the cost
  `{ system, first_installment_minor, condo_iptu_minor, monthly_total_minor }`. The cost is computed with the house
  plan at this price, and is null without a purchase month.
- `GET /api/listings?filter=all|new|cheaper|saved|hidden` → `{ listings: ListingView[], check: DownPaymentBasis }`
  - Each `ListingView` is the stored row plus `price_per_m2_minor`, `vs_area` (signed share against the median),
    `score`, badges, `previous_price_minor`, `down_payment` {ok, share, shortfall_minor} and `next_visit`.
- `PUT /api/listings/:id { status?, notes?, condo_iptu_minor? }` (partial update; the Router has no PATCH).
- `POST /api/listings/:id/visits { date, time, notes? }` and `DELETE /api/listings/visits/:visitId`.

### Ranking (pure, tested; weights in config)
Score 0–100:
- **Price per m², 80 points.** Compare with the median price per m² of `active` + `saved` listings in the same
  neighbourhood seen in the last 60 days. Because each tap only sees a sample, this is "the best of what you've
  seen", and it gets better as taps accumulate. With fewer than 5 there, use the area's median instead. Points are 80 at
  20% or more below the median, 40 at the median, 0 at 20% or more above, and linear between.
- **Parking, 10 points:** at least one space. Unknown counts as 0.
- **Near metro, 10 points:** `near_station` is set.

Condo + IPTU is **shown but not scored**, because the search never returns it and most listings would have no value.
NEW and CHEAPER are badges, not score.

### Down-payment check
The fund and FGTS at the purchase month are the same for every listing, so compute them once per request with the
existing `house.ts` logic:
- `fundAtMonth` for the house goal.
- `fgtsAtPurchase` from the house plan.

Then, per listing, a new **pure** helper in `house.ts`:

```
downPaymentCheck(priceMinor, { fundMinor, fgtsMinor, useFgts, closingRate, minDownShare })
  → { down_payment_minor, share, ok, shortfall_minor }
```

It uses the same rule as the simulator: down = min(price, fund + FGTS (if used) − price × closing rate);
ok = down ≥ price × min down share. It costs O(1) per listing, which keeps CPU within the free 10 ms.

The purchase month is `house_plan.purchase_month`, else the house goal's `target_month`. With neither, the check
is hidden and the screen says "Set a purchase month on the House page". The screen shows that month: "Down payment
by Dec 2027 (fund + FGTS)".

### Screens
**House page:** a new row, **Flats for sale ›**, opens `/house/listings`.

**`/house/listings`:**
- **Controls:** area chips, the Near-metro toggle and the **Search now** button with its progress line.
- **Filter chips:** All · New · Cheaper · Saved. Hidden listings sit behind a "Hidden (n)" row at the bottom.
- **Rows,** sorted by score:
  - a thumbnail;
  - "Santana · 78 m² · 3 bed · 1 car";
  - the price;
  - "R$ 5.064/m² · 18% below area";
  - down payment ✓, or ✗ with the shortfall;
  - badges.
- **Detail sheet:**
  - **Open on Chaves na Mão ↗** (`target="_blank" rel="noopener noreferrer"`);
  - price history;
  - notes;
  - condo + IPTU (monthly) and the **monthly cost line** (my call): first loan instalment with the House plan's
    system (SAC or Price) at this price, plus condo + IPTU, e.g. "≈ R$ 3.870/month (instalment 3.150 + condo/IPTU
    720)". The instalment line is hidden when the House plan has no loan rate;
  - Save / Hide;
  - **Schedule visit** (date + time).
- **"Upcoming visits"** list at the top when there are any.
- **Empty and error states:**
  - "Chaves na Mão didn't answer. Try again later."
  - "Searched 18 of 26…"
  - "Listings from Chaves na Mão" attribution under the list.
- **Per neighbourhood:** a "See all N on Chaves na Mão ↗" link using the reply's `searchUrl`, because a tap only
  sees part of each neighbourhood.

### Visits → Apple Calendar
- `provider: TimedItemProvider` in the listings module, with a new `ModuleName` `'listings'` and `TimedKind`
  `'listing_visit'`.
- **Title:** via `tr(settings, 'listings.visit_title', { neighbourhood })`, e.g. "Visit: flat in Santana" /
  "Visita: apartamento em Santana".
- **Notes:** the listing URL.
- **Alerts:** the day before at 9:00, and 2 hours before.
- **Timezone:** `settings.timezone`.
- Past visits stay in the feed like other items.

### Language and look
- Client words go in `lib/i18n/listings.ts` (en + pt, keys `listings.*`). Server words (the calendar title) go in
  `worker/i18n/listings.ts`.
- Built with the existing UI kit (`components/ui.tsx`). `check-i18n` must pass for the new screen.

### Content-Security-Policy (`public/_headers`)
- `connect-src` adds `https://www.chavesnamao.com.br`.
- `img-src` adds Chaves na Mão's image host. The builder finds it, because `imageUrl` is a relative path.

## Who owns what (CLAUDE.md agent rules)
- **Architect:**
  - a "v5 Listings" section in `CONTRACTS.md`;
  - in `shared/types.ts`: the `Listing*` types, and `'listings'` / `'listing_visit'` added to `ModuleName` /
    `TimedKind`;
  - `shared/listings-config.ts`;
  - wiring in `worker/index.ts` (`register` + `provider`);
  - the `public/_headers` CSP;
  - a CLAUDE.md decision line and the ownership-map row.
- **house-hunter (new builder agent):**
  - `worker/modules/listings*.ts`, `lib/chavesnamao-client.ts` and `app/house/listings/**`;
  - `migrations/0011_listings.sql`, `lib/i18n/listings.ts` and `worker/i18n/listings.ts`;
  - `tests/listings*.test.ts` and `tests/chavesnamao*.test.ts`.
  - Its agent file is rewritten from the user's draft: no scraping, no Playwright, no GitHub Actions and no e-mail.
- **House builder (finance-builder with the house brief):** in `house.ts`, the pure `downPaymentCheck` export and
  `costAtPrice(env, settings, priceMinor)`, which returns the plan's first instalment at that price using the
  existing `inputsFor` and `simulateHouse`. Also the "Flats for sale" row on `app/house/page.tsx`.
- **house-hunter agent file:** written from this spec. From the user's draft it keeps the search profile and the
  rule "never bypass CAPTCHAs, never log in with the user's accounts, stop rather than escalate when a source
  blocks".

## Testing
- **Tests first,** with fixtures shaped like the real responses: 3–4 listings with changed values, one missing
  `parkingSpots`, one bad row.
- **Covered:**
  - normalize and validation;
  - upsert and price history;
  - the NEW / CHEAPER windows;
  - median (with the area fallback) and score;
  - `downPaymentCheck` and `costAtPrice`;
  - the visit `TimedItem`;
  - the client's pages-per-neighbourhood rule, the 30-call budget, the stop on the first non-2xx, the cool-down,
    and JSON and SSE replies (with a fake `fetch`).
- **Real check:** one real tap in the browser preview against the live service, and a look at the top 10.

## Risks
- **Their service changes or closes.** Ingest drops what it can't read, and the UI says so. The saved listings
  remain.
- **One portal only,** so not the whole market. Accepted by the user.
- **Unknown rate-limit window.** Calls are sequential, capped at 30 per tap, stop on the first refusal, and wait
  out a cool-down.
- **Sampling.** A tap sees the service's first pages, not every flat (Santana alone has 1,051). The ranking is "the
  best of what you've seen", and the full list is one link away.

## Left to the builder
- Exact score-curve code within the rule above, with tests.
- The image host for `img-src`.
- The station names their proximity search recognizes (check each with one search).
- Neighbourhood spellings their index uses.
- Layout details within the UI kit.
