# v3 design — Upkeep hubs (home · car · health · renewals), Watchlist, Face ID

Status: ready for approval · 2026-11-30

## Intent and the why
The app already covers money, documents, reminders and gifts. Most of the remaining things people forget fall
into two groups. Some recur and need doing: the AC filter, the oil change, the dentist. Others expire and need
renewing: IPVA, car insurance, a driving licence. This release adds:

1. **Upkeep hubs** for home, car and health (health covers me and the people already in the gift planner), plus a
   **Renewals** view that shows everything that expires or renews on one list.
2. A **Watchlist** of films and series (want to watch / watching / watched), so there is a record to look back
   on later. Posters and "where to watch in Brazil" come from TMDB.
3. **Face ID** (a passkey) in place of typing the app password and the vault passphrase.

Success means opening the app, seeing what is due soon, tapping "Done", and having the next due date move
forward on its own. It also means never typing a password on the iPhone again.

## Goals
- One shared **upkeep engine**. An item repeats every N months, or every N km for vehicles, whichever comes
  first. "Mark done" logs the date, cost, odometer reading and notes, and moves the next due date forward.
- Assets: **home(s)** and **vehicle(s)** (name, plate, model, year, current odometer).
- Health items belong to a **person**: `person_id NULL` = me, otherwise a row in the existing `people` table
  (shared with the gift planner, so nobody is entered twice).
- Starter **templates** suited to Brazil, so a new user isn't facing a blank list. See the appendix.
- **Renewals** is a view, not a new store. It merges upkeep items flagged `is_renewal` with vault document
  expiries (read through the TimedItem aggregator, so vault content is never touched), sorted by date.
- Every dated upkeep item is a **TimedItem** (new module `upkeep`), so Apple Calendar, push and reminders pick it
  up without extra work.
- A **"Due soon" card** on Home: overdue items plus the next 30 days across every hub, km-based items included.
- **Watchlist**: search TMDB, add a film or series, set a status, rate it (1–5), note the date watched and add
  notes. For series, record free-text progress such as "S2E5". Show the poster, year, genres and the BR
  streaming providers.
- **Face ID**: a passkey login (the password login stays as a fallback) and a vault unlock through the WebAuthn
  PRF extension. The vault passphrase stays as the recovery path.
- Navigation: **More** gets "Home & Car", "Health", "Renewals" and "Watchlist". The bottom tabs don't change.

## Non-goals
- Medication dose schedules and on-time dose reminders. Health covers appointments, check-ups, vaccines, and a
  "prescription runs out" date (option A).
- Creating finance transactions automatically from upkeep costs. Bank imports already record the spending, and
  creating transactions here would count it twice. Cost is stored only in the upkeep log.
- Storing medical results or prescriptions in the health hub. Those go in the vault (encrypted).
- Watchlist release or new-episode alerts, and watchlist TimedItems. These could come later.
- Siri commands for the new hubs. These could come later.
- A login rate limit and backups. They're worth doing, but they're a separate piece of work.

## Anti-goals (would make this a failure even if it works)
- Health details leaking into calendar events, push text or logs. By default, health TimedItems carry generic
  text ("Health appointment", "Vaccine due", "Prescription renewal"). An item can opt in to showing its real
  title (`show_details`, off by default for health and on for home and car).
- Face ID that can lock the user out of their vault. The passphrase must always work, and losing or deleting a
  passkey must never destroy any data.
- A server that can decrypt the vault. The PRF output and the raw master key never leave the browser.
- The TMDB key reaching the browser.
- Breaking the free plan. TMDB is called only on search and add, plus a weekly provider refresh for titles not
  yet watched.

## Constraints (from CLAUDE.md, unchanged)
TypeScript everywhere; the Worker has zero runtime dependencies; D1 + R2; R$0/month; timezone and locale come
from settings; money is stored as integer minor units with a currency; every dated thing is a TimedItem; the app
is a static export with client components; imports in worker, lib and tests end in `.ts`; only erasable TS; no
`dangerouslySetInnerHTML`; `npm run check` must pass.

## Approaches considered
1. **Shared upkeep engine + separate watchlist + Face ID in core.** **Chosen.** Home, car and health share the
   "due → done → next due" logic, history and recurrence. Renewals is a view. Three builders can work in
   parallel.
2. One module per hub. Each could evolve freely, but the done/next-due logic, history and recurrence would be
   written three times and would drift apart.
3. Extend reminders with categories. Cheapest, but reminders have no room for km, vehicles, people, costs or
   service history, so car maintenance would feel cramped.

## Decided by the user
- Approach 1; hubs live under **More**.
- Watchlist uses **TMDB** for posters and streaming info.
- Health = **option A** (no dose schedules), and items can belong to **other people**.
- Face ID for **both** app login and the vault.
- App lock **B**: Face ID whenever the app is opened after 5 minutes away (enforced by the server).

## Design

### Upkeep engine — `worker/modules/upkeep.ts` (new module `upkeep`)
Tables (migration `0006_upkeep.sql`):
- `upkeep_assets(id, kind 'home'|'vehicle', name, plate, model, year, odometer_km, odometer_on, archived_at, created_at, updated_at)`
- `upkeep_items(id, area 'home'|'car'|'health'|'other', asset_id → upkeep_assets NULL, person_id → people NULL ON DELETE CASCADE
  (NULL = me; deleting a person deletes their health items),
  title, template_key NULL, health_kind 'appointment'|'checkup'|'vaccine'|'prescription'|'exam'|'other' NULL
  (health only), is_renewal 0/1, schedule 'after_done'|'fixed'|'once', interval_months NULL,
  interval_km NULL, fixed_rrule NULL, next_due_date NULL, next_due_km NULL, lead_days, show_details 0/1,
  notes, archived_at, created_at, updated_at)`
- `upkeep_log(id, item_id → upkeep_items CASCADE, done_on, odometer_km NULL, cost_minor NULL, currency NULL, notes, created_at)`

Rules:
- `after_done`: next due date = done date + `interval_months` (clamped to the month end, e.g. 31 Jan + 1 month =
  28/29 Feb). Next due km = odometer at completion + `interval_km`. Either limit can be null, but not both.
- `fixed`: a calendar rule, using the in-house RRULE subset in `worker/core/recurrence.ts` (e.g. IPVA every year
  on a given date). "Done" logs the completion and moves `next_due_date` to the next occurrence after the
  current one.
- `once` (e.g. "prescription runs out"): a single `next_due_date`, no interval. "Done" logs it and archives the
  item; the done sheet offers "repeat with a new date", which keeps the item active with the date typed in. *(Builder-check call.)*
- An item is **due** when the date ≤ today + lead days, or when the vehicle's odometer is within 500 km of
  `next_due_km`. It is **overdue** when either limit has passed.
- Updating a vehicle's odometer can never move it backwards (that is rejected with a clear message).
- TimedItems: one per active item with a `next_due_date`. `kind` = `upkeep_due`, or `renewal_due` when
  `is_renewal`. The item is all-day with an alert at 09:00 on the lead day and on the day itself. The title
  follows `show_details`. Health titles are generic unless the item opts in. The generic text comes from
  `health_kind`: appointment/checkup → "Health appointment", vaccine → "Vaccine due", prescription → "Prescription
  renewal", exam → "Health exam", other or null → "Health reminder". The real title is never the fallback. *(Builder-check call.)* The person's name appears only when
  `show_details` is on.
- A **NudgeProvider** covers km-based "due" or "overdue" items, and "update odometer" when a vehicle with km items
  hasn't had a reading in 60 days.
- API (under `/api/upkeep`): CRUD for assets and items; `POST items/:id/done`; `GET items/:id/log`;
  `PUT assets/:id/odometer`; `GET templates`; `POST templates/apply` (creates the chosen starter items);
  `GET due?days=30` (feeds the Home card); `GET renewals` (merged list, see below).
- **Renewals** (`GET /api/upkeep/renewals`): run the core aggregator over all providers, keep the kinds
  `renewal_due`, `doc_expiry` and `doc_renewal_start`, and expand the next occurrence of each. Finance `subscription_renewal` is **excluded**: monthly subscriptions
  would flood the list, and insurance and other yearly renewals live in upkeep (templates), so nothing
  appears twice. *(Builder-check call.)* The result is a
  list of `{date, title, module, kind, sourceRef, overdue}`, and each entry deep-links to its own screen.

UI: `app/upkeep/` with segments **Home & Car** and **Health** (the two More rows link to `?area=…`), and
`app/renewals/`. Each screen is a list grouped by asset or person, with a status pill (overdue, due soon, OK) and
a large "Done" button that opens a sheet for date, cost, km and notes. There's an item detail page with the log,
and a "Start from templates" checklist on first use.

### Watchlist — `worker/modules/watchlist.ts` + `worker/integrations/tmdb.ts`
- Table `watchlist(id, tmdb_id, media 'movie'|'tv', title, original_title, year, poster_path, genres_json,
  providers_json, providers_checked_on, status 'want'|'watching'|'watched'|'dropped', rating 1–5 NULL,
  watched_on NULL, progress NULL, notes, added_at, updated_at)`, with a UNIQUE constraint on (tmdb_id, media)
  (migration `0007_watchlist.sql`).
- `TMDB_API_KEY` is a Worker secret (TMDB v4 read access token, sent as `Bearer`). The Worker proxies
  `GET /api/watchlist/search?q=` (TMDB `search/multi`, language `pt-BR`, results limited to film/series). On add,
  it fetches details plus `watch/providers` for region **BR** and stores them. If the key is missing, search
  returns a clear 503 message and manual add (title only) still works.
- The hourly cron refreshes the providers of `want`/`watching` items once a week, a few items per run.
- Posters load straight from `https://image.tmdb.org` (`w185`/`w342`). Add `image.tmdb.org` to `img-src` in
  `public/_headers`.
- Attribution required by TMDB and JustWatch: on the watchlist page footer, "This product uses the TMDB API but is
  not endorsed or certified by TMDB" plus "Streaming data by JustWatch".
- UI `app/watchlist/`: segments Want · Watching · Watched, search sheet, poster grid on wide screens and a list on
  the phone, and a detail sheet with status, rating, date, progress, notes and providers.

### Face ID — passkeys
- **Server (Worker, zero deps):** WebAuthn registration and authentication with `attestation: 'none'`,
  `userVerification: 'required'`, `residentKey: 'required'`, ES256 (and RS256 if cheap). This needs a small
  tested CBOR decoder, COSE→JWK conversion, and a DER→raw signature conversion for ECDSA in WebCrypto. The rpId is
  the request host. Challenges are single-use and expire after 5 minutes. The sign counter is checked only when
  it is non-zero (iCloud passkeys report 0).
  Tables (migration `0008_passkeys.sql`):
  `passkeys(id, credential_id UNIQUE, public_key_jwk, alg, sign_count, label, prf_enabled, created_at, last_used_at)`
  and `webauthn_challenges(id, challenge, purpose, expires_at)`.
- Routes: `POST /api/passkeys/register/options` and `…/register/verify` (session required);
  `POST /api/login/passkey/options` and `…/verify` (public, same session cookie as a password login);
  `GET /api/passkeys` and `DELETE /api/passkeys/:id` (session required).
- **Vault unlock (client only):** when a passkey is added, or later from the vault screen, the user unlocks once
  with the passphrase. The client derives the master key bits with PBKDF2 `deriveBits`, which are the same bits
  the current non-extractable key uses. It then runs an assertion with the PRF extension (`eval.first` = a fixed
  per-vault salt), turns the PRF output into a wrapping key with HKDF-SHA256, and stores
  `{credential_id, prf_salt, wrapped_master, iv}` in `vault_meta` under key `prf:<credential_id>`. To unlock, it
  runs the assertion with PRF, unwraps, and imports the master key as **non-extractable**. Raw bytes are wiped
  from variables after use.
  - Changing the passphrase is **out of scope**: the vault has no way to do it today (`PUT /api/vault/setup` is
    409 once documents exist). Each `prf:*` entry stores a check value against the vault's current salt, so if
    a passphrase change is added later, stale entries fail safely and the user falls back to the passphrase.
    *(Builder-check call.)*
  - The passphrase form is always available ("Use passphrase instead").
  - If the device doesn't return a PRF result (iOS older than 18), Face ID for the vault stays hidden and only
    login uses Face ID.
- **App lock (user's choice: B, banking-app style):** the session locks after **5 minutes** of inactivity, and Face ID
  (or the password) reopens it.
  - Server-enforced, owned by the architect (`worker/core/auth.ts`). The cookie payload becomes
    `v2.<absoluteExp>.<lastActive>`, HMAC-signed. Each authenticated `/api/*` request checks
    `now - lastActive ≤ idle limit` and re-issues the cookie with a fresh `lastActive`. An idle session gets
    `401 { locked: true }`. The absolute limit stays at 30 days. `v1` cookies are treated as locked.
  - The idle limit is a setting: `settings.lockAfterMinutes` (1–60, default 5).
  - The client also locks straight away when the app comes back to the foreground (`visibilitychange`) after more
    than the limit, so you never see stale screens. The lock screen offers "Unlock with Face ID" first and the
    password second.
  - Not affected: Siri/Shortcuts (bearer key), the calendar feed (feed token), push and the cron.
  - The vault keeps its own Face ID prompt each time it's opened (its key lives only in memory and is dropped on
    lock).
- UI: a new **Security** page under More (`app/security/`) to add, rename and remove passkeys and to turn on Face
  ID for the vault. The login screen gets a "Sign in with Face ID" button, offered first once a passkey exists.

### Shared types and core changes (architect)
- `ModuleName` += `'upkeep'`; `TimedKind` += `'upkeep_due' | 'renewal_due'`.
- New API types in `shared/types.ts`: `UpkeepAsset`, `UpkeepItem`, `UpkeepLogEntry`, `UpkeepTemplate`, `DueItem`,
  `RenewalRow`, `WatchItem`, `TmdbSearchResult`, `PasskeyInfo`.
- `worker/index.ts`: register the upkeep TimedItemProvider and NudgeProvider, the routes, and the passkey login
  routes beside `/api/login`. Add the cron hook for the weekly watchlist provider refresh.
- `env.ts`: `TMDB_API_KEY?`. `wrangler.toml` and the README document the new secret.
- `components/AppShell.tsx`: new rows in `NAV_EXTRA` (Home & Car, Health, Renewals, Watchlist, Security).
  `app/page.tsx`: the "Due soon" card.

### Ownership and parallel build
| Builder | Owns |
|---|---|
| upkeep-builder (new agent, copied from reminders-builder) | `worker/modules/upkeep.ts`, `worker/modules/upkeep-*.ts`, `app/upkeep/**`, `app/renewals/**`, `migrations/0006_upkeep.sql`, `tests/upkeep*.test.ts` |
| watchlist-builder (new agent) | `worker/modules/watchlist.ts`, `worker/integrations/tmdb.ts`, `app/watchlist/**`, `migrations/0007_watchlist.sql`, `tests/watchlist*.test.ts` |
| passkey work (vault-builder with a Face ID brief) | `worker/integrations/passkeys.ts`, `worker/integrations/cbor.ts`, `lib/passkey-client.ts`, `lib/vault-crypto.ts` (PRF wrap/unwrap), `app/vault/**`, `app/security/**`, `migrations/0008_passkeys.sql`, `tests/passkeys*.test.ts`, `tests/vault-crypto*.test.ts` |
| architect | the contract (CONTRACTS.md "v3"), shared types, core (incl. idle-lock sessions in `auth.ts` + `lockAfterMinutes` setting), index wiring, nav, Home card, lock/login screen in the app shell, `_headers` |

Merge order: upkeep → watchlist → passkeys, then integrate and run QA end to end.

### Testing
- Upkeep: date maths (month ends, leap years), km and date "whichever first", fixed RRULE advance, odometer
  monotonic, TimedItem privacy (no health detail unless opted in), the renewals merge, template apply is
  idempotent.
- Watchlist: TMDB responses mocked (no network in tests), missing key → 503 plus manual add works, duplicate add
  refused, provider refresh batch size.
- App lock: idle > limit → 401 locked, activity refreshes `lastActive`, absolute 30-day expiry, v1 cookies locked, bearer/feed routes unaffected.
- Passkeys: CBOR decoder vectors, COSE→JWK, a signature check against a recorded real iOS assertion fixture and a
  generated P-256 key, challenge reuse and expiry rejected, wrong rpId or origin rejected, `UV` flag required;
  PRF wrap/unwrap round-trip, and an entry made for a different vault salt is rejected, with a fallback to the passphrase.

## Left to the builders
Exact screen layouts within the iOS UI kit, template wording, the per-item lead-day defaults, the TMDB fields
cached, and the batch size of the weekly provider refresh.

## Appendix — starter templates (Brazil)
- **Home:** AC filter cleaning 3 m, AC maintenance 12 m, water filter cartridge 6 m, water tank cleaning 6 m,
  smoke detector battery 12 m, pest control 6 m, gas installation check 12 m, home insurance renewal 12 m (renewal).
- **Car:** oil and filter 10,000 km / 12 m, tyre rotation 10,000 km, alignment and balancing 10,000 km, brake fluid
  24 m, air-con filter 12 m, IPVA yearly (renewal, fixed), licensing (licenciamento) yearly (renewal, fixed),
  insurance yearly (renewal).
- **Health (per person):** dentist 6 m, general check-up 12 m, eye exam 12 m, flu vaccine yearly (fixed, April),
  tetanus booster 10 years, health plan renewal (renewal), prescription runs out (one-off date, renewal).
- **Driver's licence (CNH)** stays a vault document; its expiry already feeds Renewals.
