# v3 — Upkeep hubs, Watchlist, Face ID — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> In this repo the project workflow applies on top: Phase 0 (architect) → parallel builders in worktrees → `qa-guardian` per branch → merge → integrate (`.claude/skills/parallel-build/SKILL.md`).

**Goal:** Add home/car/health upkeep with a renewals view, a TMDB-backed watchlist, and Face ID (passkey login, idle app-lock, PRF vault unlock).

**Architecture:** One new upkeep module (pure schedule logic plus API, TimedItem and Nudge providers) and one watchlist module plus a TMDB client. Passkeys are a zero-dependency WebAuthn verifier (an in-house CBOR decoder) plus a client-only PRF wrap of the vault master key. Core gains idle-lock sessions (`v2` cookie). The architect freezes the contract first, then three builders work in parallel.

**Tech Stack:** TypeScript, Cloudflare Worker (zero runtime deps), D1, Next.js static export, WebCrypto, WebAuthn, `node --test`.

**Spec:** `docs/superpowers/specs/2026-11-30-upkeep-watchlist-faceid-design.md`

## Global Constraints
- Zero runtime dependencies in `worker/`; WebCrypto only. `npm run check` (tsc + tests) must pass at the end of every task.
- Worker/lib/tests/scripts import with explicit `.ts`; React files without. Only erasable TS (no enums/namespaces).
- Money = integer minor units + ISO currency (`cost_minor` + `currency` from `settings.currency`).
- Timezone from settings (`todayIn(settings.timezone)`), never hardcoded. Dates are `YYYY-MM-DD`.
- Every dated thing is a TimedItem. Health TimedItem titles are generic unless `show_details = 1`; the real title is never the fallback.
- The TMDB token never reaches the browser and is never logged. Tests never touch the network (inject `fetch`).
- The PRF output and raw master-key bits never leave the browser. The vault passphrase always works.
- Migrations: `0007_upkeep.sql`, `0008_watchlist.sql`, `0009_passkeys.sql`. (`0003`/`0006` are reserved names in the ownership map; this supersedes the spec's 0006–0008 numbering.)
- Pages are client components; anything using `useSearchParams` sits inside `<Suspense>`. Never `dangerouslySetInnerHTML`.
- Idle lock default **5 minutes**, setting `lockAfterMinutes` 1–60; absolute session 30 days.
- TMDB attribution text, verbatim: "This product uses the TMDB API but is not endorsed or certified by TMDB." and "Streaming data by JustWatch".

## Review Focus
1. **Odometer typo or reading lower than the last one** → 400 "Odometer can't go down (last reading N km)"; the asset is unchanged. (Task 2: `odometer cannot decrease`.)
2. **"Done" with a date in the future or before the last log entry** → future dates are rejected (400), and an earlier date is allowed but never moves the next due date backwards past an already-later log. (Task 2: `done date rules`.)
3. **Deleting a person who has health items** → their health items and logs go too (CASCADE), and the agenda/calendar no longer lists them. (Task 2: `person delete cascades`.)
4. **Session idle exactly at the limit or the clock behind** → `now - lastActive ≤ limit` is OK, `> limit` is locked, and a `lastActive` in the future is locked. (Task 0: `idle boundaries`.)
5. **TMDB down, slow (8 s timeout) or key revoked** → search returns 502/503 with a plain message, add-by-name still works, and the cron refresh never throws out of `runScheduled`. (Task 5: `tmdb failures`.)

---

### Task 0: Contract v3, shared types, idle-lock sessions (architect, sequential — blocks all others)

**Files:**
- Modify: `CONTRACTS.md` (append "# v3 — Status: frozen v3"), `CLAUDE.md` (Decisions + Status lines for v3), `.claude/skills/parallel-build/SKILL.md` (ownership rows)
- Create: `.claude/agents/upkeep-builder.md`, `.claude/agents/watchlist-builder.md` (copied from `reminders-builder.md`, with the "You own" / "Deliver" lists from Tasks 1–6)
- Modify: `shared/types.ts`, `worker/core/auth.ts`, `worker/core/db.ts` (`DEFAULT_SETTINGS.lockAfterMinutes = 5`), `worker/index.ts` (session handling + settings validation), `worker/env.ts` (`TMDB_API_KEY?: string`), `public/_headers` (`img-src 'self' data: blob: https://image.tmdb.org`), `wrangler.toml` + `README.md` (document `TMDB_API_KEY`)
- Test: `tests/core.test.ts`, `tests/api.test.ts`

**Interfaces — Produces (exact, in `shared/types.ts`):**
```ts
export type ModuleName = 'finance' | 'vault' | 'reminders' | 'gifts' | 'upkeep';
// TimedKind += 'upkeep_due' | 'renewal_due'
// Settings += lockAfterMinutes: number
export type UpkeepArea = 'home' | 'car' | 'health' | 'other';
export type UpkeepSchedule = 'after_done' | 'fixed' | 'once';
export type HealthKind = 'appointment' | 'checkup' | 'vaccine' | 'prescription' | 'exam' | 'other';
export type DueStatus = 'overdue' | 'due_soon' | 'ok';
export interface UpkeepAsset { id: string; kind: 'home' | 'vehicle'; name: string; plate: string | null; model: string | null; year: number | null; odometer_km: number | null; odometer_on: ISODate | null; archived_at: string | null; created_at: string; updated_at: string }
export interface UpkeepItem { id: string; area: UpkeepArea; asset_id: string | null; person_id: string | null; title: string; template_key: string | null; health_kind: HealthKind | null; is_renewal: 0 | 1; schedule: UpkeepSchedule; interval_months: number | null; interval_km: number | null; fixed_rrule: string | null; next_due_date: ISODate | null; next_due_km: number | null; lead_days: number; show_details: 0 | 1; notes: string | null; archived_at: string | null; created_at: string; updated_at: string }
export interface UpkeepItemView extends UpkeepItem { status: DueStatus; last_done_on: ISODate | null; asset_name: string | null; person_name: string | null }
export interface UpkeepLogEntry { id: string; item_id: string; done_on: ISODate; odometer_km: number | null; cost_minor: Minor | null; currency: string | null; notes: string | null; created_at: string }
export interface UpkeepTemplate { key: string; area: UpkeepArea; title: string; health_kind: HealthKind | null; is_renewal: 0 | 1; schedule: UpkeepSchedule; interval_months: number | null; interval_km: number | null; fixed_month: number | null; lead_days: number }
export interface DueItem { item_id: string; area: UpkeepArea; title: string; due_date: ISODate | null; due_km: number | null; status: DueStatus; asset_name: string | null; person_name: string | null }
export interface RenewalRow { date: ISODate; title: string; module: ModuleName; kind: TimedKind; sourceRef: { module: ModuleName; entityId: string }; overdue: boolean }
export type WatchStatus = 'want' | 'watching' | 'watched' | 'dropped';
export interface WatchProvider { id: number; name: string; logo_path: string | null; type: 'flatrate' | 'free' | 'ads' | 'rent' | 'buy' }
export interface WatchItem { id: string; tmdb_id: number | null; media: 'movie' | 'tv'; title: string; original_title: string | null; year: number | null; poster_path: string | null; genres: string[]; providers: WatchProvider[]; providers_checked_on: ISODate | null; status: WatchStatus; rating: number | null; watched_on: ISODate | null; progress: string | null; notes: string | null; added_at: string; updated_at: string }
export interface TmdbSearchResult { tmdb_id: number; media: 'movie' | 'tv'; title: string; original_title: string | null; year: number | null; poster_path: string | null; overview: string | null }
export interface PasskeyInfo { id: string; label: string; prf_enabled: boolean; created_at: string; last_used_at: string | null }
export interface PrfEntry { credential_id: string; prf_salt: string; iv: string; wrapped: string }
// NudgeKind += 'upkeep_km_due' | 'upkeep_odometer'
```
`worker/core/auth.ts` (replace the v1 session functions; keep the exports others use):
- `createSessionCookie(env, url, now = Date.now()): Promise<string>` → payload `v2.<absExp>.<lastActive>`, signed.
- `sessionState(request, env, lockAfterMinutes: number, now = Date.now()): Promise<'ok' | 'locked' | 'none'>` — `none` = no cookie, bad signature or past absExp; `locked` = valid but `now - lastActive > limit`, or `lastActive > now + 60_000`, or a `v1` cookie.
- `refreshSessionCookie(request, env, url, now = Date.now()): Promise<string | null>` → a new cookie keeping `absExp`, with `lastActive = now`; null when the current one was refreshed < 30 s ago.
- `isAuthenticated` stays (true only for `'ok'`), used by `/api/session`.

`worker/index.ts`: `/api/session` → `{ authenticated, locked }`; an authenticated API call in `'locked'` state → `401 { error: 'Locked', locked: true }`; a successful dispatch appends the refreshed `set-cookie`. `PUT /api/settings` accepts `lockAfterMinutes` (integer 1–60). Leave the hook points `providers`, `nudgeProviders` and `runScheduled` unchanged for now (Task 10 wires the modules).

- [ ] **Step 1: Write failing tests** in `tests/core.test.ts`: `idle boundaries` — with limit 5: a cookie active 300 000 ms ago → `'ok'`; 300 001 ms → `'locked'`; `lastActive` 2 min in the future → `'locked'`; past absExp → `'none'`; a v1-format cookie → `'locked'`; a tampered signature → `'none'`. `refresh keeps absExp` — `absExp` is unchanged and `lastActive` = now. In `tests/api.test.ts`: `app lock: idle session returns 401 locked, password login reopens it` (build a cookie with `now - 6 min` via `createSessionCookie(env, url, Date.now() - 360_000)` then check that GET `/api/goals` → 401 and `data.locked === true`); `settings: lockAfterMinutes 0 and 61 rejected, 10 accepted`.
- [ ] **Step 2: Run** `npm test` → the new tests FAIL.
- [ ] **Step 3: Implement** the auth functions and index changes above; add the types; bump `CONTRACTS.md` to frozen v3 with sections per Tasks 1–9 (copy each task's Interfaces block); create the two agent files; add the ownership rows:
  `upkeep-builder` → `worker/modules/upkeep*.ts`, `app/upkeep/**`, `app/renewals/**`, `migrations/0007_upkeep.sql`, `tests/upkeep*.test.ts`;
  `watchlist-builder` → `worker/modules/watchlist.ts`, `worker/integrations/tmdb.ts`, `app/watchlist/**`, `migrations/0008_watchlist.sql`, `tests/watchlist*.test.ts`;
  `vault-builder (passkeys brief)` → `worker/integrations/cbor.ts`, `worker/integrations/webauthn.ts`, `worker/integrations/passkeys.ts`, `lib/passkey-client.ts`, `lib/vault-crypto.ts`, `worker/modules/vault.ts`, `app/vault/**`, `app/security/**`, `migrations/0009_passkeys.sql`, `tests/passkeys*.test.ts`, `tests/vault-crypto*.test.ts`.
- [ ] **Step 4: Run** `npm run check` → PASS.
- [ ] **Step 5: Commit** `contract: v3 frozen — upkeep, watchlist, passkeys; idle-lock sessions`.

---

### Task 1: Upkeep schedule logic (upkeep-builder)

**Files:** Create `worker/modules/upkeep-schedule.ts`, `worker/modules/upkeep-templates.ts`. Test: `tests/upkeep.test.ts`.

**Interfaces — Produces:**
- `advanceAfterDone(item: Pick<UpkeepItem, 'interval_months' | 'interval_km'>, doneOn: ISODate, odometerKm: number | null): { next_due_date: ISODate | null; next_due_km: number | null }` — date = `addMonthsClamp(doneOn, interval_months)`; km = `odometerKm + interval_km` (null if either is null).
- `advanceFixed(rrule: string, currentDue: ISODate): ISODate` — the first occurrence strictly after `currentDue` (use `expand` from `worker/core/recurrence.ts`, window up to 11 years).
- `dueStatus(item: Pick<UpkeepItem, 'next_due_date' | 'next_due_km' | 'lead_days'>, today: ISODate, odometerKm: number | null): DueStatus` — overdue if `date < today` or `odometer ≥ next_due_km`; due_soon if `date ≤ today + lead_days` or `odometer ≥ next_due_km − 500`; else ok.
- `GENERIC_HEALTH_TITLES: Record<HealthKind | 'none', string>` = appointment/checkup → "Health appointment", vaccine → "Vaccine due", prescription → "Prescription renewal", exam → "Health exam", other/none → "Health reminder".
- `timedTitle(item: Pick<UpkeepItem, 'area' | 'title' | 'health_kind' | 'show_details'>, personName: string | null): string` — health and not show_details → generic; otherwise `title` plus `" — <person>"` when a person is set and show_details is on.
- `validateItem(fields): string | null` — error message or null. Rules: after_done needs interval_months or interval_km; interval_km only when the asset is a vehicle; fixed needs fixed_rrule + next_due_date; once needs next_due_date; health needs area 'health' with person_id nullable; lead_days 0–90.
- `TEMPLATES: UpkeepTemplate[]` — exactly the spec appendix list, keys like `home.ac_filter`, `car.oil`, `car.ipva`, `health.dentist`, `health.prescription`.

- [ ] **Step 1: Write failing tests:** `advanceAfterDone month end` (`2027-01-31` + 1 → `2027-02-28`; `2028-01-31` + 1 → `2028-02-29`); `advanceAfterDone km` (40 000 + 10 000 → 50 000; null odometer → null km); `advanceFixed yearly` (`FREQ=YEARLY;BYMONTH=1;BYMONTHDAY=20`, current `2027-01-20` → `2028-01-20`); `dueStatus whichever first` (date ok but km within 500 → due_soon; km passed → overdue; date yesterday → overdue); `health titles never leak` (every HealthKind and null with show_details 0 → generic, never containing the title); `validateItem rules` (each rule above returns a message); `templates are well-formed` (unique keys, each passes `validateItem` with a sample date).
- [ ] **Step 2: Run** `node --test tests/upkeep.test.ts` → FAIL.
- [ ] **Step 3: Implement** the functions above.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `upkeep: schedule logic, health privacy titles, templates`.

---

### Task 2: Upkeep API, providers and renewals (upkeep-builder)

**Files:** Create `migrations/0007_upkeep.sql`, `worker/modules/upkeep.ts`. Test: `tests/upkeep-api.test.ts` (uses `handle()` + `createD1`/`applyMigrations` like `tests/api.test.ts`; wire temporarily by importing `upkeep.register` into a local `Router` if index wiring isn't in yet).

**Interfaces — Consumes:** Task 1 functions; `collectItems`, `expandItems`, `makeItem`, `nineAm` from `worker/core/timed-items.ts`. **Produces:**
- Tables as in the spec (`upkeep_assets`, `upkeep_items` with `person_id REFERENCES people(id) ON DELETE CASCADE`, `asset_id REFERENCES upkeep_assets(id) ON DELETE CASCADE`, `upkeep_log` with `item_id ... ON DELETE CASCADE`), plus indexes on `upkeep_items(area)` and `upkeep_log(item_id, done_on)`.
- `export function register(router: Router, providers: TimedItemProvider[]): void` with these routes:
  `GET/POST /api/upkeep/assets`, `PUT/DELETE /api/upkeep/assets/:id` (DELETE sets `archived_at`), `PUT /api/upkeep/assets/:id/odometer {km, on?}`;
  `GET /api/upkeep/items?area=` → `{ items: UpkeepItemView[] }`, `POST /api/upkeep/items` (optional `last_done_on` logs it and advances), `PUT/DELETE /api/upkeep/items/:id`;
  `POST /api/upkeep/items/:id/done {done_on, odometer_km?, cost_minor?, notes?, repeat_on?}` → `{ item: UpkeepItemView, log: UpkeepLogEntry }`;
  `GET /api/upkeep/items/:id/log` → `{ log: UpkeepLogEntry[] }`;
  `GET /api/upkeep/templates` → `{ templates }`; `POST /api/upkeep/templates/apply { asset_id?, person_id?, items: { key, last_done_on?, due_date? }[] }` → `{ created: number, skipped: number }` (skip when an active item with the same `template_key` + asset/person exists);
  `GET /api/upkeep/due?days=30` → `{ items: DueItem[] }` (overdue first, then by date; km-only items included by status);
  `GET /api/upkeep/renewals` → `{ renewals: RenewalRow[] }`: `collectItems(providers)` filtered to kinds `renewal_due | doc_expiry | doc_renewal_start`. For a non-recurring item the date is `item.date`; for a recurring one, the first expanded occurrence ≥ today. Keep date ≤ today + 400; `overdue = date < today`; sort ascending.
- `export const provider: TimedItemProvider` — one all-day item per active item with `next_due_date`; kind `renewal_due` if `is_renewal` else `upkeep_due`; alerts `[nineAm(lead_days), nineAm(0)]` (deduplicated); title `timedTitle()`; notes `null` for health unless show_details.
- `export const nudgeProvider: NudgeProvider` — `upkeep:km:<itemId>:<next_due_km>` (`upkeep_km_due`, warn/bad, push true) for km due_soon/overdue; `upkeep:odometer:<assetId>:<YYYY-MM>` (`upkeep_odometer`, info, push false) when a vehicle has active km items and `odometer_on` is null or > 60 days old.
- Done rules: `done_on` > today → 400 "Done date can't be in the future". `after_done` advances from `max(done_on, latest log done_on)`. `fixed` → `advanceFixed`. `once` → set `archived_at` unless `repeat_on` is given (then `next_due_date = repeat_on`). When `odometer_km` > the asset's odometer, update the asset. `cost_minor` must be an integer ≥ 0; `currency = settings.currency`.

- [ ] **Step 1: Write failing tests:** `crud and area filter`; `odometer cannot decrease` (45 000 then 44 000 → 400 with message containing "45000" or "45.000", and the asset is unchanged); `done date rules` (future → 400; an earlier date than the latest log doesn't move next due backwards); `done advances after_done / fixed / once` (once archives; once with repeat_on stays active); `person delete cascades` (DELETE `/api/people/:id` → the item and log are gone, and the provider lists nothing for them); `templates apply is idempotent` (second apply → created 0); `timed items are privacy-safe` (a health item titled "Psychiatrist Dr X" → provider title "Health appointment", notes null; show_details 1 → title contains "Psychiatrist"); `renewals merge vault and upkeep` (a vault doc with expiry + a renewal item → both, sorted; a past date → overdue true); `km nudge ids are stable`.
- [ ] **Step 2: Run** `node --test tests/upkeep-api.test.ts` → FAIL.
- [ ] **Step 3: Implement** the migration and module.
- [ ] **Step 4: Run** `npm run check` → PASS.
- [ ] **Step 5: Commit** `upkeep: API, TimedItem + nudge providers, renewals view`.

---

### Task 3: Upkeep UI (upkeep-builder)

**Files:** Create `app/upkeep/page.tsx` (`?area=home|car|health`, inside `<Suspense>`), `app/upkeep/item/page.tsx` (`?id=`), `app/renewals/page.tsx`. Use `components/ui.tsx` (Group, Row, PageHeader) and `lib/api.ts`.

- **Home & Car** (`area=home` and `area=car` as segments on one screen): groups by asset; each row shows the title, a status pill (red overdue / orange due soon / grey ok), "in 12 days" or "at 50.000 km", and a **Done** button opening a sheet (date default today, cost in BRL, km for vehicles, notes; for `once`, a "Repeat on" date). Also: an "Add vehicle/home" form, a vehicle "Update odometer" action, and "Start from templates" when the area has no items (a checklist with an optional "last done" per item and a date for fixed items).
- **Health:** groups by person ("Me" first, then people from `/api/people`). The add form has a person picker, a type (`health_kind`), and a "Show details in calendar" toggle (default off).
- **Item page:** edit fields, the log list (date · km · cost · notes), delete.
- **Renewals:** a list sorted by date, with overdue rows on top in red. Each row deep-links by `sourceRef` (`vault` → `/vault?doc=<id>`, `upkeep` → `/upkeep/item?id=<id>`).

- [ ] **Step 1:** Run `npx next build` → it passes before the change (baseline).
- [ ] **Step 2:** Build the pages; amounts entered as text are converted with `lib/money.ts` to minor units.
- [ ] **Step 3: Run** `npm run check && npx next build` → PASS. Manually check (`npm run dev`): add a vehicle, apply the car templates, mark the oil change done with km, and see the next due move.
- [ ] **Step 4: Commit** `upkeep: Home & Car, Health and Renewals screens`.

---

### Task 4: TMDB client (watchlist-builder)

**Files:** Create `worker/integrations/tmdb.ts`. Test: `tests/watchlist.test.ts`.

**Interfaces — Produces:**
- `class TmdbError extends Error { status: number }`
- `searchTitles(token: string, q: string, fetchImpl: typeof fetch = fetch): Promise<TmdbSearchResult[]>` — `GET https://api.themoviedb.org/3/search/multi?query=<q>&language=pt-BR&include_adult=false&page=1`, header `Authorization: Bearer <token>`, `AbortSignal.timeout(8000)`; keep `media_type` movie|tv; max 20; title = `title ?? name`; year from `release_date ?? first_air_date`.
- `getDetails(token, media: 'movie' | 'tv', tmdbId: number, fetchImpl = fetch): Promise<Pick<WatchItem, 'title' | 'original_title' | 'year' | 'poster_path' | 'genres' | 'providers'>>` — `/3/<media>/<id>?language=pt-BR&append_to_response=watch/providers`; providers from `["watch/providers"].results.BR` across `flatrate | free | ads | rent | buy`, deduplicated by id, keeping the first type in that order.
- `getProviders(token, media, tmdbId, fetchImpl = fetch): Promise<WatchProvider[]>` — `/3/<media>/<id>/watch/providers`, same BR rule.
- Errors: 401 → `TmdbError(503, 'TMDB rejected the API key')`; other non-2xx/timeouts → `TmdbError(502, 'TMDB is not responding right now')`. Never include the token in messages.

- [ ] **Step 1: Write failing tests** with a fake `fetch` recording the URL and headers: `search maps movie and tv, drops person`; `search sends bearer and pt-BR`; `details picks BR providers in order and dedupes`; `no BR providers → []`; `401 → TmdbError 503`; `500 and timeout → 502`; `error messages never contain the token`.
- [ ] **Step 2: Run** `node --test tests/watchlist.test.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `watchlist: TMDB client`.

---

### Task 5: Watchlist API, provider refresh (watchlist-builder)

**Files:** Create `migrations/0008_watchlist.sql`, `worker/modules/watchlist.ts`. Test: `tests/watchlist.test.ts` (add).

**Interfaces — Consumes:** Task 4. **Produces:**
- Table `watchlist` per the spec (`genres_json`, `providers_json` TEXT; `UNIQUE(tmdb_id, media)`; `rating` CHECK 1–5).
- `export function register(router: Router, deps: { fetch?: typeof fetch } = {}): void`:
  `GET /api/watchlist?status=` → `{ items: WatchItem[] }` (watched sorted by `watched_on` desc, others by `added_at` desc);
  `GET /api/watchlist/search?q=` (q 2–100 chars) → `{ results }`. Without `TMDB_API_KEY` → 503 "Add the TMDB_API_KEY secret to search TMDB. You can still add titles by name.";
  `POST /api/watchlist` `{ tmdb_id, media }` (fetches details) or `{ title, media, year? }` (manual) → 201 `{ item }`; duplicate tmdb → 409 "Already on your list";
  `PUT /api/watchlist/:id { status?, rating?, watched_on?, progress?, notes? }` — status → `watched` without `watched_on` sets today; rating null or 1–5;
  `DELETE /api/watchlist/:id`; `POST /api/watchlist/:id/refresh` (providers now).
- `export async function refreshStaleProviders(env: Env, now: Date, fetchImpl: typeof fetch = fetch, limit = 5): Promise<{ refreshed: number }>` — status want/watching, tmdb_id set, `providers_checked_on` null or ≤ today − 7, oldest first. It returns `{ refreshed: 0 }` without a key and never throws (it catches per item).

- [ ] **Step 1: Write failing tests:** `add from tmdb stores details`; `manual add without key works`; `search without key → 503 message`; `duplicate → 409`; `watched sets watched_on today`; `rating 0 and 6 rejected`; `tmdb failures` (search with fetch rejecting → 502 with a plain message; `refreshStaleProviders` with a throwing fetch resolves `{ refreshed: 0 }`); `refresh picks only stale want/watching, max limit`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** `npm run check` → PASS.
- [ ] **Step 5: Commit** `watchlist: API and weekly provider refresh`.

---

### Task 6: Watchlist UI (watchlist-builder)

**Files:** Create `app/watchlist/page.tsx`.

- Segments **Want · Watching · Watched**. On the phone: a list row with poster `https://image.tmdb.org/t/p/w185<poster_path>` (a grey box when null), title, year and the first 3 provider names. At ≥ 900px: a poster grid (`w342`).
- A "+" button opens a search sheet (debounced 400 ms). Tapping a result adds it. On a 503, show the message and an "Add by name" form.
- Detail sheet: status, star rating, watched date, progress (series only, placeholder "S2E5"), notes, providers grouped "Stream / Rent / Buy", refresh and delete.
- Footer, verbatim: "This product uses the TMDB API but is not endorsed or certified by TMDB." and "Streaming data by JustWatch".
- [ ] **Step 1:** Build the page. **Step 2: Run** `npm run check && npx next build` → PASS. **Step 3: Commit** `watchlist: screens`.

---

### Task 7: CBOR + WebAuthn verification (vault-builder, passkeys brief)

**Files:** Create `worker/integrations/cbor.ts`, `worker/integrations/webauthn.ts`. Test: `tests/passkeys.test.ts`, with fixtures in `tests/fixtures/webauthn.ts`.

**Interfaces — Produces:**
- `decodeCbor(bytes: Uint8Array): unknown` and `decodeCborPrefix(bytes: Uint8Array): { value: unknown; length: number }` — major types 0–5 and 7 (false/true/null/undefined), definite lengths only, maps → `Map<number | string, unknown>`, byte strings → `Uint8Array`. Throws on indefinite lengths, floats, tags, nesting depth > 16, or trailing bytes (`decodeCbor` only).
- `parseAuthData(bytes: Uint8Array): { rpIdHash: Uint8Array; up: boolean; uv: boolean; signCount: number; credentialId?: Uint8Array; publicKey?: Map<number, unknown> }`
- `coseToJwk(cose: Map<number, unknown>): { jwk: JsonWebKey; alg: -7 | -257 }` — EC2 P-256 (kty 2, crv 1) and RSA (kty 3); anything else throws "Unsupported key type".
- `derToRawEcdsa(der: Uint8Array): Uint8Array` → 64 bytes (r‖s left-padded/trimmed to 32).
- `verifyRegistration(input: { attestationObject: string; clientDataJSON: string; expectedChallenge: string; expectedOrigins: string[]; rpId: string }): Promise<{ credentialId: string; jwk: JsonWebKey; alg: -7 | -257; signCount: number }>` (base64url inputs/outputs).
- `verifyAssertion(input: { authenticatorData: string; clientDataJSON: string; signature: string; expectedChallenge: string; expectedOrigins: string[]; rpId: string; jwk: JsonWebKey; alg: -7 | -257; storedSignCount: number }): Promise<{ signCount: number }>`.
- Checks, each with its own error message: `type` (`webauthn.create` / `webauthn.get`), challenge equality, origin ∈ expectedOrigins, rpIdHash = SHA-256(rpId), UP and UV set, signature over `authData ‖ SHA-256(clientDataJSON)`, sign count (when both stored and new are non-zero, new must be > stored).

- [ ] **Step 1: Write failing tests:** CBOR vectors from RFC 8949 Appendix A (ints, negative, bytes, text, arrays, maps, true/false/null) plus `rejects indefinite length` and `rejects trailing bytes`; `derToRawEcdsa` (a 33-byte r with a leading 0x00 → 32); a **generated round-trip** — the test makes a P-256 key with WebCrypto, builds authData + clientData + attestationObject (`fmt: 'none'`) by hand with a tiny test-only CBOR encoder in the fixture file, signs, and checks that `verifyRegistration` then `verifyAssertion` pass; tamper cases each fail: wrong challenge, wrong origin, wrong rpId, UV flag cleared, flipped signature byte, sign count going backwards (5 → 3), sign count both zero accepted.
- [ ] **Step 2: Run** `node --test tests/passkeys.test.ts` → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `passkeys: CBOR decoder and WebAuthn verification`.

---

### Task 8: Passkey routes and login (vault-builder, passkeys brief)

**Files:** Create `migrations/0009_passkeys.sql`, `worker/integrations/passkeys.ts`. Test: `tests/passkeys.test.ts` (add).

**Interfaces — Consumes:** Task 7, `createSessionCookie` (Task 0). **Produces:**
- Tables `passkeys(id, credential_id UNIQUE, public_key_jwk, alg, sign_count, label, prf_enabled, created_at, last_used_at)` and `webauthn_challenges(id, challenge, purpose 'register'|'login', expires_at)`.
- `export function register(router: Router): void` (session required): `POST /api/passkeys/register/options` → `{ challenge_id, options }` (rp `{ id: url.hostname, name: 'Life Admin' }`, user id = constant base64url of SHA-256("life-admin-single-user"), user name "Life Admin", ES256 + RS256, `residentKey: 'required'`, `userVerification: 'required'`, `attestation: 'none'`, `excludeCredentials` = existing, `extensions: { prf: {} }`); `POST /api/passkeys/register/verify { challenge_id, credential, label, prf_enabled }` → 201 `{ passkey: PasskeyInfo }`; `GET /api/passkeys` → `{ passkeys: PasskeyInfo[] }`; `PUT /api/passkeys/:id { label }`; `DELETE /api/passkeys/:id` (also deletes `vault_meta` key `prf:<credential_id>`).
- `export async function handlePublic(request: Request, env: Env, url: URL): Promise<Response | null>` for `POST /api/login/passkey/options` → `{ challenge_id, options: { challenge, rpId, userVerification: 'required', timeout: 60000 } }` and `POST /api/login/passkey/verify { challenge_id, credential }` → 200 with a session `set-cookie`, updating `sign_count`/`last_used_at`. Any failure → 401 "Face ID sign-in failed" after a 400 ms delay. Returns `null` for other paths.
- Challenges: 32 random bytes, single-use (`DELETE … RETURNING`), 5-minute expiry, expired rows purged on each options call. `expectedOrigins = [url.origin, env.DEV_ALLOWED_ORIGIN].filter(Boolean)`.

- [ ] **Step 1: Write failing tests** (using the Task 7 fixture builder): `register then login sets a session cookie`; `challenge is single-use` (replay → 401); `expired challenge → 401`; `register requires session` (401 without a cookie); `unknown credential → 401`; `delete passkey removes its prf entry`; `register challenge can't be used for login` (purpose mismatch → 401).
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** `npm run check` → PASS.
- [ ] **Step 5: Commit** `passkeys: registration and Face ID login routes`.

---

### Task 9: Vault PRF unlock + Security page (vault-builder, passkeys brief)

**Files:** Modify `lib/vault-crypto.ts`, `worker/modules/vault.ts`, `app/vault/page.tsx`. Create `lib/passkey-client.ts`, `app/security/page.tsx`. Test: `tests/vault-crypto.test.ts`, `tests/passkeys.test.ts`.

**Interfaces — Produces:**
- `lib/vault-crypto.ts`: `deriveMasterBits(passphrase: string, setup): Promise<Uint8Array>` (PBKDF2 `deriveBits` 256, same parameters as `unlockVault`; verifies the check value first, throws "Wrong passphrase"); `importMasterKey(bits: Uint8Array): Promise<CryptoKey>` (AES-GCM, **non-extractable**); `wrapMasterBits(bits: Uint8Array, prfOutput: ArrayBuffer, vaultSalt: string, credentialId: string, prfSalt: string): Promise<PrfEntry>`; `unwrapWithPrf(entry: PrfEntry, prfOutput: ArrayBuffer, vaultSalt: string): Promise<CryptoKey>`. The wrapping key = HKDF-SHA256(prfOutput, salt empty, info `"life-admin vault prf v1"`) → AES-GCM; AAD = `"prf-v1:" + vaultSalt + ":" + credentialId`. Callers `fill(0)` the bits after use.
- `worker/modules/vault.ts`: `GET /api/vault/setup` must return **only** the setup keys (`salt`, `iterations`, `check_iv`, `check_ct`) — not `prf:*` rows. `GET /api/vault/prf` → `{ entries: PrfEntry[] }`; `PUT /api/vault/prf/:credentialId` (the credential must exist in `passkeys` → else 404; fields are base64 with sane max lengths) stores JSON under `prf:<credentialId>`; `DELETE /api/vault/prf/:credentialId`.
- `lib/passkey-client.ts` (browser): `registerPasskey(label: string): Promise<PasskeyInfo>`, `loginWithPasskey(): Promise<void>`, `prfForVault(entries: PrfEntry[]): Promise<{ credentialId: string; output: ArrayBuffer } | null>` (uses `extensions.prf.evalByCredential`, local random challenge, `userVerification: 'required'`; null when there's no PRF result), and the pure helpers `b64urlToBytes`, `bytesToB64url`, `toCreationOptions(json)`, `toRequestOptions(json)`.
- Vault screen: when entries exist, "Unlock with Face ID" comes first and "Use passphrase instead" is always visible. After a passphrase unlock with a PRF-capable passkey and no entry, offer "Use Face ID for the vault next time" (`deriveMasterBits` → `prfForVault` → `wrapMasterBits` → PUT). A PRF failure or unwrap failure falls back silently to the passphrase form with the message "Face ID couldn't unlock the vault — use your passphrase". The key is dropped on app lock (listen to the app-context lock event from Task 10).
- Security page: list passkeys (label, created, last used, "Vault" badge if a PRF entry exists), "Add Face ID passkey", rename, remove (confirm), "Lock after" minutes setting (1–60) saved via `PUT /api/settings`.

- [ ] **Step 1: Write failing tests:** `prf wrap round-trip` (random bits + random 32-byte prfOutput → `unwrapWithPrf` yields a key that decrypts a doc made with the passphrase-derived key); `prf entry for a different vault salt is rejected`; `wrong prf output rejected`; `deriveMasterBits wrong passphrase throws`; `imported key is non-extractable`; in passkeys/api tests: `vault setup never returns prf entries`; `prf PUT for unknown credential → 404`; pure helpers round-trip base64url.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** (crypto and routes, then screens). **Step 4: Run** `npm run check && npx next build` → PASS.
- [ ] **Step 5: Commit** `vault: Face ID unlock via passkey PRF; Security page`.

---

### Task 10: Integrate (architect, after QA approves Tasks 1–9; merge order upkeep → watchlist → passkeys)

**Files:** Modify `worker/index.ts`, `components/AppShell.tsx`, `components/app-context.tsx`, `lib/api.ts`, `app/page.tsx`, the login screen in the shell, `app/more/page.tsx` (if needed). Test: `tests/api.test.ts`.

- `providers` += `upkeep.provider`; `nudgeProviders` += `upkeep.nudgeProvider`; `upkeep.register(r, providers)`, `watchlist.register(r)`, `passkeys.register(r)`; in `handleApi` call `passkeys.handlePublic` before the auth check; `runScheduled` gains `watchlist.refreshStaleProviders(env, now)` as a third settled task (reported as `watchlist`).
- `NAV_EXTRA` gains, in order before Apple Calendar: Home & Car (`/upkeep?area=home`), Health (`/upkeep?area=health`), Renewals (`/renewals`), Watchlist (`/watchlist`); then Security (`/security`) before Settings. Pick icons from the existing `IconName` set or add them to `ui.tsx`.
- Home `app/page.tsx`: a "Due soon" card from `GET /api/upkeep/due?days=30` (max 5 rows plus "See all"); hidden when empty.
- Lock flow: `lib/api.ts` on a 401 with `locked: true` → `onLocked()`; the app context holds `locked` state and shows a lock screen ("Unlock with Face ID" first when `GET /api/passkeys`-backed flag `hasPasskey` was cached at last unlock, then the password). On `visibilitychange` → visible after > `lockAfterMinutes` since the last API activity, lock immediately and emit a `life-admin:lock` window event (the vault listens and drops its key). The login screen gets "Sign in with Face ID".
- [ ] **Step 1: Write failing tests** in `tests/api.test.ts`: `agenda includes upkeep items`; `calendar feed shows generic health title` (the ICS for a health item contains "Health appointment", not the real title); `run-jobs reports watchlist refresh without a key`; `passkey login route reachable without a session, register route not`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** `npm run check && npx next build` → PASS.
- [ ] **Step 5:** `qa-guardian` end-to-end review (security focus: health privacy in ICS/push, TMDB key never in responses/logs, passkey replay, vault fallback). Fix → re-run until it approves.
- [ ] **Step 6: Commit** `integrate v3: upkeep, watchlist, passkeys, app lock` and update `CLAUDE.md` Status.
