# Life Admin app

Personal app for: **money tracking · document vault · reminders · gift planning**,
all linked to **Apple Calendar**.

## How work happens here
- Built by parallel agents (`.claude/agents/`). Start with the **architect** agent and the
  **parallel-build** skill. Builders only touch their own folders (ownership map in
  `.claude/skills/parallel-build/SKILL.md`).
- `CONTRACTS.md` is the single source of truth for shared types and interfaces.
  Only the architect edits it.
- Tests first for every module. A task is done only when its tests pass and
  `qa-guardian` approves.

## Skills (read the one that matches your work)
| Skill | When |
|---|---|
| `parallel-build` | orchestrating agents, phases, merge order |
| `money-tracking` | anything touching amounts, budgets, bills, imports |
| `document-vault` | anything touching documents, encryption, expiry |
| `reminders-gifts` | dates, recurrence, notifications, people, gift ideas |
| `apple-calendar-sync` | ICS feed, iCloud CalDAV, EventKit |
| `free-deploy` | hosting, deploy, PWA install, push, staying within free limits |

## Non-negotiables
1. Money = integer minor units + ISO currency. Never floats.
2. Vault content is encrypted at rest and never appears in logs, notifications or calendar events.
3. Timezone and locale come from user settings (IANA zone); never hardcoded.
4. No bank passwords, no Apple ID passwords — only file imports and app-specific passwords.
5. Every dated thing is a `TimedItem`; calendar sync and reminders consume only TimedItems.

## Decisions
- Budget: **R$ 0/month** — free tiers only (see `free-deploy` skill)
- Platform: **web app installable on iPhone (PWA)** — native later only if worth 99 USD/yr
- Stack: **TypeScript everywhere**. Front end = **Next.js (App Router) as a static export** (`next build` → `out/`);
  back end = **Cloudflare Worker** in `worker/` (TypeScript, zero runtime deps) serving `/api` + `/calendar`
  and the `out/` assets. One Worker, one deploy, fits the free plan.
- Why static export (not server-side Next on Cloudflare): single-user app needs no SSR; the Worker stays tiny and free.
- Data: **D1** (SQLite) + **R2** (encrypted vault files). Calendar: **subscribed ICS feed** (token hashed, rotatable).
- Currency / number format: **BRL / pt-BR** (UI text English; dates en-GB). Timezone setting (default America/Sao_Paulo).
- First savings goal: **House fund — R$100,000 by 2027-12** (R$55k start, 0.75%/month estimate).
- Auth: single user, `APP_PASSWORD` secret → HMAC-signed HttpOnly SameSite=Strict cookie.
- Vault crypto: WebCrypto PBKDF2-SHA256 (600k) → AES-256-GCM master key; per-doc data keys (lib/vault-crypto.ts).
- Recurrence: tested in-house RRULE subset (`worker/core/recurrence.ts`).
- Look (v2): **native iPhone style** (system font, grouped lists, iOS system colours, light + dark). Phone = bottom
  tabs Home · Money · House · Vault · More; wide screens (≥ 900px) = Mac-style sidebar + two columns. UI kit in `components/ui.tsx`.
- Import: Nubank CSV (account + card) and any bank's OFX; no bank connections. Card purchases are expenses on the
  purchase date; paying the card bill is a transfer (never counted twice).
- Forecast: next 30 days from in-forecast account balances (anchor balance + later transactions) + income, bills,
  card bill, goal deposits.
- CDI: Banco Central SGS API (series 4389 CDI, 432 Selic), fetched daily by the hourly Cron job; shown as an estimate.
- Push: Web Push with VAPID keys (secrets), hourly Cron (`5 * * * *`), sent once per alert/nudge (`push_log`).
- Siri: Shortcuts call `/api/siri/*` with a revocable bearer key (hash stored); keys never open the rest of the API.
- No shared access: single user only.
- v3 **Upkeep hubs**: one shared upkeep engine (`worker/modules/upkeep*.ts`, module `upkeep`) for home, car and health
  under More ("Home & Car", "Health"). Items repeat every N months or N km (whichever first), or follow a fixed RRULE,
  or happen once; "Done" logs date/cost/km/notes and moves the next due date. Health items belong to me or a `people`
  row (shared with gifts; deleting a person cascades). Health TimedItems use generic titles unless `show_details`.
  Upkeep costs are never written to finance (imports already record the spending).
- v3 **Renewals** is a view, not a store: upkeep `renewal_due` + vault `doc_expiry`/`doc_renewal_start` from the
  TimedItem aggregator (finance subscription renewals excluded).
- v3 **Watchlist**: films/series via **TMDB** (posters, BR streaming providers). `TMDB_API_KEY` is a Worker secret
  (`npx wrangler secret put TMDB_API_KEY`), proxied by the Worker, never sent to the browser or logged. Without it,
  manual add by name still works. Weekly provider refresh in the hourly Cron. TMDB/JustWatch attribution on the page.
- v3 **Face ID = passkeys** (WebAuthn, zero-dep verifier): passkey login beside the password; vault unlock via the
  WebAuthn **PRF** extension wrapping the master key client-side (passphrase always works as recovery).
- v3 **Idle app lock**: the session cookie (`v2.<absExp>.<lastActive>`) locks after `settings.lockAfterMinutes` idle
  (1–60, **default 5**); locked API calls get `401 { locked: true }`; Face ID or the password reopens it. Absolute
  session limit stays 30 days. Bearer (Siri), the calendar feed, push and Cron are not affected.
- v4 **Weekly review + allowance** (module `review`, `worker/modules/review*.ts`, `app/review`): computed on demand, only
  "reviewed" marks stored (`review_marks`). Allowance = monthly income − bills/subscriptions − yearly bills/12 − goal
  deposits (as of the month start), spread per day over Monday–Sunday weeks (a week belongs to its Monday's month),
  carry resets monthly; bill payments matched once (±12 days, ±25%) never count as spending. The 30-day forecast is a
  warning only. Sunday push at `settings.reviewHour` (default 18), Month (1st) and Year (1 Jan) recaps; no amounts in pushes.
- v4 **Pets** = `people.kind = 'pet'` (+ `species`), shared by gifts and the Health hub; pet treatments use
  `health_kind = 'other'` (the CHECK is never rebuilt); pet items default to `show_details = 1`.
- v4 **Português**: `settings.uiLanguage` (`'en' | 'pt-BR'`, default en), separate from `locale` (numbers/money). Client
  words in `lib/i18n/<module>.ts` via `useT()`; server words (nudges, pushes, calendar titles) in `worker/i18n/<module>.ts`
  via `tr(settings, key)`; dates follow the UI language. `scripts/check-i18n.ts` keeps literal English out of screens.
  API error messages and Siri stay English (except `/api/siri/wallet` replies).
- v4 **Appearance**: System / Light / Dark per device (`localStorage['la:theme']`, `lib/theme.ts`), applied before
  first paint as `<html data-theme>`; dark CSS rules use both the guarded media query and `[data-theme="dark"]`.
- v4.2 **Apple Pay** → Shortcuts 'Transação/Carteira' automation → `/api/siri/wallet` (structured; merchant verbatim;
  one automation per card; dedupe 3 min; foreign currency skipped). No FinanceKit (native-only, not in Brazil).
- v5 **House hunting** ("Flats for sale", module `listings`): **Search now** in the browser calls Chaves na Mão's official
  MCP service (no auth, CORS `*`) — 30 sequential calls per tap, cool-down, no Cron/background search (their terms forbid
  automated collection; the user chose to keep every result anyway). Every returned listing is stored with price history;
  ranked by price/m² vs neighbourhood median + parking + metro neighbourhood; down-payment check from the House plan;
  visits are TimedItems. QuintoAndar/ZAP/VivaReal/OLX/Imovelweb/Loft/Lopes/Netimóveis rejected (blocked or terms).
- v5.1 **Vault file viewer** (`app/vault/FileView|PdfView|ZoomViewer.tsx`, `lib/file-view.ts`, `lib/pdf.ts`): the file decrypts in
  memory when a document opens; full screen with pinch zoom; PDFs drawn by Mozilla **pdf.js** (`pdfjs-dist`, exact version, the
  only front-end library beyond Next/React, loaded only for a PDF). `scripts/copy-pdfjs.ts` copies its worker, fonts, character maps and
  plain-JS decoders to git-ignored `public/pdfjs` on `npm run dev` / `npm run build` (so never run bare `next build`).
  No WebAssembly, no scripting, CSP unchanged. Leaving the app = share sheet on touch devices, download on computers.
  Known limit: leaving with a document open locks the vault, but iOS's app-switcher picture still shows it (seen in Safari
  on iOS 18.2; `blur` and `visibilitychange` both arrive after the picture is taken). Still to check in the installed app.

## Code conventions
- `shared/types.ts` = API types used by both Worker and app. Change it first when an API changes.
- Worker/lib/tests/scripts import with explicit `.ts` extensions (Node runs them natively via type stripping);
  React files (`app/`, `components/`) import without extensions. Only erasable TS syntax (no enums/namespaces).
- Money = integer minor units. Never render user data with `dangerouslySetInnerHTML`.
- Pages are client components; anything using `useSearchParams` sits inside `<Suspense>` (static export rule).
- v4 UI words: screens call `const t = useT()` and never hard-code text; keys live in the module's own
  `lib/i18n/<module>.ts` (`en` + `pt`, keys prefixed `<module>.`); server text uses `tr(settings, key)` from
  `worker/core/i18n.ts` with `worker/i18n/<module>.ts`. Check a screen with `node scripts/check-i18n.ts <paths>`.
- `npm run check` (tsc + tests) must pass before a change is done.

## Status
v1 (TypeScript + Next.js) built: goals, finance, bills, vault, reminders, gifts, calendar feed, PWA.
v2 built (CONTRACTS.md "v2"): accounts + Nubank/OFX import, budgets, forecast, subscription nudges,
house simulator + FGTS + CDI, push notifications, Siri/Shortcuts, iOS-style UI.
v3 built (CONTRACTS.md "v3" + "v3.1", plan `docs/superpowers/plans/2026-11-30-upkeep-watchlist-faceid.md`): upkeep
(Home & Car, Health with private calendar titles, Renewals view, Home "Due soon"), Watchlist (TMDB, `TMDB_API_KEY`
secret), Face ID passkeys (login + PRF vault unlock), idle app lock. Still to verify on a real iPhone: Face ID
login/unlock, vault PRF, push deep links.
**v4 built** (CONTRACTS.md "v4" + "v4.1", plan `docs/superpowers/plans/2026-12-01-reviews-allowance-pets-i18n.md`): weekly
review + allowance (Home card, Sunday push, Month/Year in review), pets in Gifts and the Health hub, Português UI (screens,
pushes, calendar titles; `check-i18n` is part of `npm run check`), System/Light/Dark appearance per device. Still to verify
on a real iPhone: Face ID login/unlock, vault PRF, push deep links (incl. review pushes → `/review`), no theme flash in the
installed app, login screen in the last language used.
**v4.2 built** (CONTRACTS.md "v4.2", plan `docs/superpowers/plans/2026-12-01-wallet-automation.md`): Apple Pay → Shortcuts
'Transação/Carteira' automation → `/api/siri/wallet`. Still to verify on a real iPhone: the automation and iOS labels.
**v5 house hunting** (CONTRACTS.md "v5 Listings", plan `docs/superpowers/plans/2026-12-04-house-hunting.md`): `/house/listings`.
Still to verify: a search on the deployed free plan (D1 query budget; local SQLite has no limit), and on a real
iPhone: Search now from the installed app, visit alerts.
