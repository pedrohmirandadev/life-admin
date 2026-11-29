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

## Code conventions
- `shared/types.ts` = API types used by both Worker and app. Change it first when an API changes.
- Worker/lib/tests/scripts import with explicit `.ts` extensions (Node runs them natively via type stripping);
  React files (`app/`, `components/`) import without extensions. Only erasable TS syntax (no enums/namespaces).
- Money = integer minor units. Never render user data with `dangerouslySetInnerHTML`.
- Pages are client components; anything using `useSearchParams` sits inside `<Suspense>` (static export rule).
- `npm run check` (tsc + tests) must pass before a change is done.

## Status
v1 (TypeScript + Next.js) built: goals, finance, bills, vault, reminders, gifts, calendar feed, PWA.
v2 in progress (CONTRACTS.md "v2"): accounts + Nubank/OFX import, budgets, forecast, subscription nudges,
house simulator + FGTS + CDI, push notifications, Siri/Shortcuts, iOS-style UI.
