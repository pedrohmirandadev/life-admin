# Contracts — Status: frozen v4 (v1 below, v2, v3 and v4 additions at the end)

Stack-agnostic. The architect translates these into real types for the chosen stack.
Types: `ID` = string (UUID/ULID) · `Date` = local calendar date `YYYY-MM-DD` ·
`Instant` = UTC timestamp · `TZ` = IANA zone id · `Money` = `{ amountMinor: int64, currency: ISO4217 }`.

## Core (owner: architect)
```
Person      { id, name, relationship?, photoRef?, notes?, createdAt: Instant, updatedAt: Instant }
Settings    { currency: ISO4217, locale: BCP47, timezone: TZ, privacyMode: bool,
              defaultLeadDays: map<kind, int>, calendarMode: "feed"|"caldav"|"eventkit" }
```

## TimedItem — the glue between modules
```
TimedItem {
  id: string                 // "<module>:<entityId>:<kind>[:<occurrenceDate>]", deterministic
  module: "finance" | "vault" | "reminders" | "gifts"
  kind: "bill_due" | "subscription_renewal" | "goal_deposit" | "goal_checkin"
        | "doc_expiry" | "doc_renewal_start"
        | "occasion" | "buy_gift_by" | "custom"
  title: string              // already privacy-safe
  notes?: string             // already privacy-safe
  allDay: bool
  date: Date                 // first occurrence when recurring
  time?: "HH:MM"             // local time when !allDay
  tz: TZ
  recurrence?: string        // RFC 5545 RRULE
  alertsMinutesBefore: int[]  // minutes before start; negative = after (all-day 9:00 = -540)
  sourceRef: { module, entityId }   // for deep links back into the app
  updatedAt: Instant
}

interface TimedItemProvider {
  module: string
  listTimedItems(env, settings): Promise<TimedItem[]>   // series level; expandItems() makes occurrences
}
```

## Finance (owner: finance-builder)
```
Account       { id, name, type: "checking"|"savings"|"credit"|"cash"|"other", currency, archived }
Category      { id, name, parentId?, kind: "expense"|"income"|"transfer" }
Transaction   { id, accountId, date: Date, money: Money, categoryId, payee?, note?,
                transferPairId?, fx?: { rate: string, date: Date, source: string },
                linkedRef?: string, importRef?: string, deletedAt?: Instant, createdAt: Instant }
Budget        { id, categoryId, month: "YYYY-MM", limit: Money, rollover: bool }
RecurringBill { id, payee, money: Money, rrule: string, kind: "bill"|"subscription",
                accountId?, categoryId, autopay: bool, lastPaidDate?: Date, active: bool }
SavingsGoal   { id, name, target: Money, targetDate: Date, startBalance: Money,
                expectedMonthlyReturn: string /* decimal, e.g. "0.0075" */,
                depositDayOfMonth: int, accountIds: ID[], status: "active"|"reached"|"paused" }
GoalContribution { id, goalId, month: "YYYY-MM", amount: Money, transactionId?: ID }

interface FinanceApi {
  recordExpense(input: { money: Money, categoryName: string, date: Date,
                         note?: string, linkedRef: string }): Transaction  // idempotent on linkedRef
}
```

## Vault (owner: vault-builder)
```
VaultDocument {
  id, type: "passport"|"national_id"|"drivers_licence"|"visa"|"insurance"|"vehicle"
            |"warranty"|"contract"|"receipt"|"other",
  ownerPersonId?: ID, issueDate?: Date, expiryDate?: Date, leadDays?: int, tags: string[],
  encrypted: { ciphertextRef, nonce, wrappedDataKey, keyVersion },  // file + sensitive fields
  createdAt, updatedAt
}
```

## Reminders (owner: reminders-builder)
```
Reminder { id, title, allDay, date?, dateTime?, tz, rrule?, alertsMinutesBefore: int[],
           notes?, status: "active"|"done", snoozedUntil?: Instant }

interface ReminderEngine {
  registerProvider(p: TimedItemProvider): void
  listUpcoming(from: Date, to: Date): TimedItem[]     // merged, sorted, deduped
  exportItems(from: Date, to: Date): TimedItem[]      // for calendar sync
  reschedule(): void                                  // idempotent
}
```

## Gifts (owner: gifts-builder)
```
Occasion  { id, personId, type: "birthday"|"anniversary"|"holiday"|"custom", label?,
            date: Date, yearKnown: bool, rrule: string, leadDays?: int }
GiftIdea  { id, personId, occasionId?, text, link?, estimatedPrice?: Money,
            status: "idea"|"bought"|"given", boughtAt?: Date, givenAt?: Date,
            expenseTransactionId?: ID, notes? }
GiftBudget{ id, scope: "person"|"occasionType", scopeRef: string, year: int, limit: Money }
```

## Calendar sync (owner: calendar-sync-builder)
```
CalendarSyncState { timedItemId, externalUid, etag?, contentHash, lastSyncedAt: Instant }
FeedToken         { id, tokenHash, createdAt, revokedAt? }
```

## v2.1 amendments (architect, after QA)
- Goals (CDI mode): the IR bracket uses the goal's full length (average holding = months from start_month to
  target_month / 2), so it's constant for the life of a goal.
- Goal status (both modes): for the status only, a logged deposit of at least 90% of plan_deposit_minor counts as
  on plan (gap_minor stays the raw difference; "needed per month from now" always re-plans). After the deadline
  (months_remaining = 0) a goal more than max(R$ 1, 1% of plan deposit) short of its target is 'behind'.
  goal_behind uses the same status. Known limitation: on long goals a large CDI move can still flip a plan-follower
  to 'behind' because today's rate is applied to past months (storing the rate per logged month would fix it).
- `/api/siri/*` with a missing/revoked key returns 401 with a ShortcutReply body `{ok:false, speech, error}`.
- `lib/money.ts parseMoney`: thousands separators must all be the same character, different from the decimal
  mark; a lone leading "0" group is rejected ("0,500", "1.234,567", "1,234,56" → error).
- Push: `push_log` gains status/attempts/payload/due_at (0005_push.sql); failed sends are retried hourly for 24 h;
  at most 40 push requests per run.
- Import: when a source has no ids, ref = fast 53-bit hash of `date|amount|title (lowercased, trimmed, spaces
  collapsed, digits kept)|n-th occurrence` — digits kept so card instalments ("Parcela 4/10" vs "5/10") stay distinct.
  At most 2,000 rows per commit; ≤ 40 D1 queries per request. Undo soft-deletes; re-importing restores rows of undone
  batches. A statement balance only re-anchors when its date ≥ the account's anchor_date.
- Nudges: price_increase only for subscriptions. Forecast: accounts with no balance ever set don't count towards the
  start balance; with none set, `days` is empty and `stale_accounts` lists them.

## v5 Listings (house-hunter, 2026-12-04): "Flats for sale" from Chaves na Mão, on a tap
Spec `docs/superpowers/specs/2026-12-04-house-hunting-design.md`, plan `docs/superpowers/plans/2026-12-04-house-hunting.md`.

**Search**
- **Source:** Chaves na Mão's official MCP service `POST https://www.chavesnamao.com.br/api/mcp/`, tool
  `search_realty_listings`. No auth; CORS `*`.
- **Who calls it:** the **browser** (`lib/chavesnamao-client.ts`), only when the user taps "Search now". There is
  no Cron or background search: the user was told Chaves na Mão's terms forbid automated collection, and chose to
  keep every listing their searches return.
- **Limits:** calls are sequential; 30 per tap; pages per neighbourhood = `min(3, floor(30 / chosen))`. The client
  stops at the first non-2xx or a 10 s timeout. Cool-down is 3 min after a tap, 10 min after a 429; the 3 min is
  recorded when the tap starts (`RunDeps.onStart`), so leaving mid-tap cannot start a second one at once.
- **Client → Worker:** only the fields `normalizeResult` reads are sent, at most 60 results per ingest request.
  A neighbourhood whose results include no flat of its own (their filter is a loose match) is reported as empty.
- **Profile:** `shared/listings-config.ts` (`LISTINGS`) holds the profile and the 26 neighbourhoods. Near metro means
  the neighbourhood is in `LISTINGS.metroNeighbourhoods`, because the service's `proximity` search doesn't filter.
- **Types** in `shared/types.ts`: `Listing*`, `DownPayment*`, `ModuleName += 'listings'`,
  `TimedKind += 'listing_visit'`.

**Storage**
- Migration `0011_listings.sql` creates `listings` (`UNIQUE(source, external_id)`), `listing_prices` (a row only
  when the price changes), `listing_visits` and `listing_neighbourhoods`.

**API** (session cookie)
- `POST /api/listings/ingest` with `ListingIngestBody` → `ListingIngestResult`.
  - Bad rows are dropped: not `venda` / `apartamento`, a non-integer price, over R$ 450k, under 50 m² or over
    400 m² (`maxAreaM2`, typos), a foreign url, or a city + neighbourhood outside the configured ones.
  - A flat's `area_key` comes from its own city + neighbourhood (`areaOf`), not from the batch.
  - A batch is stored in a fixed number of D1 statements (`json_each`): ≤ 10 queries per request for 60 rows
    (free plan: 50). A price row is added whenever the price differs from the last recorded one, or none exists.
  - Re-ingesting never changes `status`, `notes` or `condo_iptu_minor`.
- `GET /api/listings?filter=all|new|cheaper|saved|hidden&area=all|guarulhos|north|east` → `ListingsResponse`. `all` = active + saved, sorted by
  score desc, then price per m² asc. At most the best 200 (within the area) plus every saved one; `total_count` = matches before the cap.
  Detail and PUT read only the listing's own area.
- `GET /api/listings/:id` → `ListingDetail`.
- `PUT /api/listings/:id` with `{ status?, notes?, condo_iptu_minor? }`.
- `POST /api/listings/:id/visits` with `{ date, time, notes? }` → 201.
- `DELETE /api/listings/visits/:visitId`.

**Ranking and badges**
- **Score** 0–100: price per m² against the neighbourhood median, 80 points. The median uses active + saved listings
  seen within 60 days, needs at least 5 values, and falls back to the area median, then neutral (40). Points are
  80 at −20%, 40 at the median and 0 at +20%. Parking adds 10, near metro adds 10.
- **Suspect:** more than 60% below the median (`suspectBelow`) is a typo or a rent price: `suspect: true`, no price
  points, ranked after every plausible listing, and a "Check price and size" chip.
- **NEW** = first seen within 7 days. **CHEAPER** = the latest price row is below the previous one and within
  30 days.

**House**
- `house.ts` exports `downPaymentCheck` (pure, same rule as the simulator), `houseBasis`
  (month = `purchase_month ?? goal.target_month`) and `costAtPrice` (the plan system's first instalment).

**Visits**
- `listings.provider` gives one TimedItem per visit, kind `listing_visit`.
  - **Title:** `tr('listings.visit_title', { neighbourhood })`.
  - **Notes:** the listing url.
  - **Alerts:** the day before at 9:00, and 2 h before.
- Push deep link: `/house/listings?visit=<id>`.

**Screen and words**
- `app/house/listings/page.tsx`, reached from a "Flats for sale" row on `/house`.
- Words in `lib/i18n/listings.ts` and `worker/i18n/listings.ts`.
- CSP adds `https://www.chavesnamao.com.br` to `connect-src` and `img-src`.

## Contract change log
- v5 — Listings (house hunting) above: `listings` module, migration `0011_listings.sql`, `shared/listings-config.ts`,
  `Listing*` types, `house.ts` down-payment/cost exports, `/house/listings`, CSP for chavesnamao.com.br.
- v0 — initial draft shipped with the agent kit.
- v0.1 — added SavingsGoal, GoalContribution, goal_deposit / goal_checkin TimedItems.
- v1 — TimedItem uses date + time; providers return series; SQL schema in migrations/0001_init.sql is the source of truth for columns.

---

# v2 — Status: frozen v2 (2026-11-29)

New features: accounts, Nubank/OFX import, budgets, recurring income, 30-day forecast, subscription
nudges, house simulator + FGTS, automatic CDI, push notifications, Siri/Shortcuts, iOS-style UI.
Source of truth for columns: `migrations/0002_v2.sql`. Source of truth for API shapes: `shared/types.ts`
(v2 section). Builders never edit either; ask the architect. If you need extra columns/tables, add
**your own** migration file: finance `0003_finance.sql`, house `0004_house.sql`, push `0005_push.sql`,
shortcuts `0006_shortcuts.sql` (only if needed; never edit 0001/0002).

## Core (architect) — already implemented
- `worker/core/nudges.ts`: `NudgeProvider { module, listNudges(env, settings): Promise<Nudge[]> }`,
  `collectNudges()`, routes `GET /api/nudges`, `POST /api/nudges/:id/dismiss` (`{}` or `{snooze_days}`),
  `DELETE /api/nudges/:id/dismiss`. Nudge ids are deterministic so a dismissal sticks; include the
  value that would make it news again (e.g. the new price) in the id.
- `worker/core/text.ts`: `normalizePayee()` — use it for every payee comparison/rule/match.
- `worker/core/auth.ts`: `authenticateBearer()`; `/api/siri/*` accepts only a live bearer key
  (table `api_tokens`), never the cookie. Everything else needs the cookie.
- `worker/index.ts`: `providers` (TimedItems), `nudgeProviders` (finance, house),
  `runScheduled(env, now)` = hourly Cron (`5 * * * *`) → `bcb.refreshRatesIfStale` + `push.dispatchNotifications`;
  `POST /api/system/run-jobs` runs it on demand (dev).
- UI kit `components/ui.tsx`: `PageHeader{title, subtitle?, action?, back?}`, `Section{title, action?}`,
  `Columns` (2 cols on wide screens), `Group` + `Row{icon,color,lead,title,sub,value,valueClass,href,onClick}`,
  `Icon`, `IconSq`, `Ring`, `Bar`, `Chip`, `Segmented`, `ForecastChart{forecast}`, `NudgeList{nudges,onChanged}`,
  `GoalCard`, `useLoad`, `optional()`, `useMoney`. Page CSS lives in `app/globals.css` (architect); use its
  classes (`card`, `group`, `cell`, `stats`, `chip`, `seg`, `btn`, `small`, `secondary`, …) — no new CSS files.
- Home (`app/page.tsx`) reads: `/api/goals`, `/api/agenda`, `/api/finance/summary`, `/api/budgets`,
  `/api/forecast`, `/api/nudges`, `/api/house`. Links to `/money?add=expense`, `/money/import`, `/house/goal?id=`.

## FinanceApi v2 (finance-builder) — `worker/modules/finance.ts` (+ optional `finance-*.ts`)
Exported functions (signatures fixed; stubs exist):
- `nudgeProvider: NudgeProvider` — kinds: `subscription_suggest` (≥3 charges, same normalized payee,
  amount ±10%, ~monthly 26–35 days or yearly 360–370; actions: "Add as subscription" → `POST /api/bills`,
  "Not a subscription" → dismiss), `price_increase` (latest matched charge > bill amount by >2%; title like
  "Netflix went up to R$ 59,90"; body "Was R$ 44,90 — R$ 180 more a year"; actions "Keep it" → `PUT /api/bills/:id {amount_minor}`,
  "Remind me to cancel" → `POST /api/reminders` 2 days before next renewal), `renewal_soon` (subscription
  renews in ≤7 days; "Still using it?" actions "Keep" (snooze via dismiss) / "Cancel subscription" → `PUT /api/bills/:id {active:false}`),
  `budget_near` (≥85%), `budget_over`, `low_balance` (forecast lowest < 0), `stale_balance` (forecast account
  balance older than 14 days). `push: true` only for price_increase, budget_over, low_balance, renewal_soon.
- `buildForecast(env, settings, days=30): Promise<Forecast>` — start = sum of balances of accounts with
  `in_forecast=1` and type checking/cash. Events from today+1 … today+days−1 (plus today's not-yet-paid ones):
  income (kind income), bills/subscriptions paid from checking, **card bill** on the card's next due day
  = what the card owes (its balance) + card-paid bills/subscriptions dated before the closing day,
  goal deposits from `goals.upcomingGoalDeposits()`. Skip a bill occurrence already matched by a transaction
  in its cycle. `lowest` = minimum end-of-day balance (ties → earliest).
- `budgetStatuses(env, settings, month): Promise<BudgetStatus[]>` — spent = −sum(expense transactions in the
  category that month, all accounts); rollover carries `available − spent` from `start_month` on.
- `guessCategory(env, payee, amountMinor): Promise<string>` — learned `category_rules` (normalized payee,
  longest pattern contained wins) → built-in keyword table (ifood/rappi → Eating out; uber/99/posto → Transport;
  mercado/carrefour/pao de acucar/assai → Groceries; netflix/spotify/disney/prime → Subscriptions;
  farmacia/drogasil/raia → Health; "pagamento de fatura"/"pagamento recebido" → Card bill payment; …) → Income if > 0 → Other.

Endpoints:
- `GET/POST /api/accounts`, `PUT /api/accounts/:id` (`{name,type,institution,card_closing_day,card_due_day,in_forecast,archived}`
  and `{balance_minor, balance_date?}` re-anchors), `DELETE /api/accounts/:id` (archive when it has transactions).
- Transactions: `account_id` on create/list (default `acc_main`; `?account_id=` filter);
  `PUT /api/transactions/:id {category_id?, payee?, note?, learn?=true}` — changing a category upserts a rule.
- `POST /api/import/preview {account_id, content, file_name?, source?}` → `ImportPreview` (auto-detect source;
  max 2 MB text). `POST /api/import/commit` same body + `overrides?: {line, category_id}[]`, `set_balance?: boolean`
  → `{ batch: ImportBatch, account: Account }`. `GET /api/import/batches`, `DELETE /api/import/batches/:id` (undo).
  Formats: Nubank account CSV `Data,Valor,Identificador,Descrição` (dd/mm/yyyy, dot decimal, signed; ref = Identificador);
  Nubank card CSV `date,title,amount` (+ older `date,category,title,amount`; purchases positive → store negative;
  "Pagamento recebido" → Card bill payment, positive); OFX 1.x SGML and 2.x XML (`STMTTRN` TRNAMT/DTPOSTED/FITID/NAME/MEMO,
  `LEDGERBAL` → balance; bank and credit-card statements). Parse amounts as strings → minor units, never floats.
  Dedupe by `(account_id, import_ref)`; when a source lacks ids, ref = sha256 of `date|amount|normalizedPayee|n-th occurrence`.
- Card bill payments are transfers: in checking `Pagamento de fatura` → `cat_card_payment`. `/api/finance/summary`
  must count only `cat_savings` as savings and ignore other transfers.
- `GET /api/budgets?month=` → `{month, budgets: BudgetStatus[]}`; `PUT /api/budgets/:categoryId {limit_minor, rollover?}`;
  `DELETE /api/budgets/:categoryId`.
- `GET /api/forecast?days=30` (1–90) → `Forecast`.
- Bills: `kind` may be `income`; new fields `interval_months` (1|12), `account_id`, `match_pattern`; responses include `next_date`.
  TimedItems: no change for bills/subscriptions (income emits none); yearly subscriptions use `yearlyOn`.
- UI (`app/money/**`): Money overview (month nav, spent/income/left, budgets with bars, transactions grouped
  by day with category edit, accounts with balances), `/money?add=expense` opens the add form, `/money/import`
  (pick file → preview with counts → choose categories → import; list of past imports with Undo),
  `/money/budgets`, `/money/bills` (bills, subscriptions, income; yearly cost of subscriptions; nudges for finance),
  `/money/forecast` (chart + day list). Use the UI kit.

## House v2 (house-builder) — `worker/modules/house.ts`, `worker/modules/goals.ts`, `worker/integrations/bcb.ts`
- Goals: accept/return `return_mode`, `cdi_percent`, `tax_mode`. When `return_mode='cdi'`, the plan uses
  `netMonthlyReturn(cdiAnnual, cdiPercent, taxMode, monthsRemaining)` = `((1+cdi)^(1/12) − 1) × percent × (1 − IR)`
  with IR by average holding time (months remaining / 2): ≤6 → 22.5%, ≤12 → 20%, ≤24 → 17.5%, else 15%; `exempt` → 0.
  No rate stored yet → fall back to `monthly_return`, `rate_source='cdi_unavailable'`. Always labelled an estimate.
  Keep `upcomingGoalDeposits()` (used by the forecast) and `computePlan()` behaviour/tests.
- `bcb.refreshRatesIfStale(env, now, fetchImpl = fetch)`: at most once per day (by `fetched_at`), GET
  `https://api.bcb.gov.br/dados/serie/bcdata.sgs.4389/dados/ultimos/1?formato=json` (CDI % a.a.) and series `432`
  (Selic target % a.a.); store decimal strings in `rates`; 10 s timeout; never throws; no personal data in requests.
- `GET /api/rates` → `{ cdi: RateInfo|null, selic: RateInfo|null }`; `POST /api/rates/refresh`.
- `GET /api/house` → `{ plan: HousePlan, simulation: HouseSimulation|null, scenarios: HouseScenario[], cdi: RateInfo|null }`
  (scenarios: purchase month and the 6 / 12 / 18 / 24 months after it). `PUT /api/house {...HousePlan fields}` → same shape.
  `POST /api/house/simulate {...overrides}` → `{ simulation }` (nothing saved).
- Simulator (pure, tested): fund at purchase = goal plan balance projected to that month (actual so far + plan
  deposits after); FGTS at purchase = balance grown at 3% a year (monthly `(1.03)^(1/12)−1`) + monthly deposits
  (estimate); closing costs = price × rate; down = min(price, fund + FGTS(if used) − closing costs);
  loan = price − down; SAC (constant amortization; first/last installment) and Price (PMT); monthly rate
  `(1+annual)^(1/12)−1`; problems when down < min share or first installment > income share; `max_price_minor`
  solves both rules. Integer minor units out, rounding at the edge.
- `nudgeProvider`: `fgts_update` when FGTS balance is older than 35 days; `goal_behind` when the house goal is behind.
- UI: `app/house/**` — House page (fund ring + FGTS + "what you can buy" summary, simulator with price/month/
  system/rate inputs and SAC vs Price comparison, scenarios table, CDI line: "100% of CDI ≈ 0,9x% a month after tax —
  estimate, updated <date>"), `/house/goal?id=` (move the plan table here from `app/money/goal`, delete the old page),
  `components/goal-form.tsx` gains return mode/CDI % /tax.

## Push v2 (reminders-builder) — `worker/integrations/push.ts` (+ `worker/modules/reminders.ts`)
- RFC 8291 (aes128gcm) payload encryption + RFC 8292 VAPID (ES256 JWT) with WebCrypto only, zero dependencies.
  Keys: `VAPID_PUBLIC_KEY` (base64url uncompressed P-256 point), `VAPID_PRIVATE_KEY` (base64url 32-byte d),
  `VAPID_SUBJECT`. `scripts/vapid-keys.ts` prints a new pair.
- `GET /api/push` → `PushStatus`; `POST /api/push/subscribe {endpoint, keys:{p256dh, auth}, label?}` (upsert by endpoint);
  `DELETE /api/push/devices/:id`; `POST /api/push/test`.
- `dispatchNotifications(env, settings, {providers, nudgeProviders}, now)`: for each agenda occurrence, each alert
  whose instant (local date/time in settings.timezone minus `alertsMinutesBefore`) falls in `(now − 65 min, now]`,
  send once (`push_log` key `alert:<occurrenceId>:<offset>`); then each nudge with `push: true` once (`nudge:<id>`).
  Respect `privacyMode` (no amounts in push text). 404/410 from the push service deletes the subscription;
  other errors bump `failures`. Payload JSON `{title, body, url}`. Never log endpoints or keys.
- `public/sw.js`: `push` → `showNotification` (always visible), `notificationclick` → focus/open `url`.
- UI `app/notifications/page.tsx`: explains "Add to Home Screen first" on iPhone; "Turn on notifications" button
  (permission requested from the tap), device list with remove, "Send a test".

## Shortcuts v2 (shortcuts-builder) — `worker/integrations/shortcuts.ts`
- Keys (cookie): `GET /api/shortcuts/tokens`, `POST /api/shortcuts/tokens {name}` → `{ token, api_token }`
  (token shown once; store sha256 only, use `randomToken()`), `DELETE /api/shortcuts/tokens/:id` (revoke).
- Siri (bearer, all return `ShortcutReply`): `POST /api/siri/expense {text}` ("45,90 mercado", "card 120 uber";
  amount via locale-aware parsing, "card"/"cartão" → `acc_card`; category via `finance.guessCategory`; speech
  mentions what's left in that category's budget via `finance.budgetStatuses` when there is one);
  `GET /api/siri/summary` (spent this month vs budget, lowest balance in 30 days via `finance.buildForecast`,
  next bill); `POST /api/siri/reminder {text}` (understands today/tomorrow/hoje/amanhã, weekday names, dd/mm;
  default tomorrow); `POST /api/siri/gift {text}` ("Mãe: perfume"; reuse the gifts route through the router);
  `GET /api/siri/house` (house fund progress + on track/behind). Short sentences, pt-BR money format.
- UI `app/shortcuts/page.tsx`: create/revoke keys, then step-by-step instructions per action for the Shortcuts
  app ("Get Contents of URL", method, header `Authorization: Bearer …`, JSON body, "Speak Text").

## v2.1 amendments (architect, after QA)
- Goals (CDI mode): the IR bracket uses the goal's full length (average holding = months from start_month to
  target_month / 2), so it's constant for the life of a goal.
- Goal status (both modes): for the status only, a logged deposit of at least 90% of plan_deposit_minor counts as
  on plan (gap_minor stays the raw difference; "needed per month from now" always re-plans). After the deadline
  (months_remaining = 0) a goal more than max(R$ 1, 1% of plan deposit) short of its target is 'behind'.
  goal_behind uses the same status. Known limitation: on long goals a large CDI move can still flip a plan-follower
  to 'behind' because today's rate is applied to past months (storing the rate per logged month would fix it).
- `/api/siri/*` with a missing/revoked key returns 401 with a ShortcutReply body `{ok:false, speech, error}`.
- `lib/money.ts parseMoney`: thousands separators must all be the same character, different from the decimal
  mark; a lone leading "0" group is rejected ("0,500", "1.234,567", "1,234,56" → error).
- Push: `push_log` gains status/attempts/payload/due_at (0005_push.sql); failed sends are retried hourly for 24 h;
  at most 40 push requests per run.
- Import: when a source has no ids, ref = fast 53-bit hash of `date|amount|title (lowercased, trimmed, spaces
  collapsed, digits kept)|n-th occurrence` — digits kept so card instalments ("Parcela 4/10" vs "5/10") stay distinct.
  At most 2,000 rows per commit; ≤ 40 D1 queries per request. Undo soft-deletes; re-importing restores rows of undone
  batches. A statement balance only re-anchors when its date ≥ the account's anchor_date.
- Nudges: price_increase only for subscriptions. Forecast: accounts with no balance ever set don't count towards the
  start balance; with none set, `days` is empty and `stale_accounts` lists them.

## Contract change log
- v2 — accounts, import, budgets, recurring income, forecast, nudges, house plan, rates, push, Shortcuts keys,
  hourly Cron job; GoalPlan gains `monthly_return_used`, `rate_source`.
- v2.1 — QA amendments above.

---

# v3 — Status: frozen v3 (2026-11-30)

New features: upkeep hubs (home · car · health) with a Renewals view, a TMDB-backed Watchlist, Face ID (passkey
login, idle app lock, PRF vault unlock). Spec: `docs/superpowers/specs/2026-11-30-upkeep-watchlist-faceid-design.md`.
Plan (tasks referenced below): `docs/superpowers/plans/2026-11-30-upkeep-watchlist-faceid.md`.
Source of truth for API shapes: `shared/types.ts` (v3 section). Builders never edit it; ask the architect.
Migrations: upkeep `0007_upkeep.sql`, watchlist `0008_watchlist.sql`, passkeys `0009_passkeys.sql`
(`0003`/`0006` stay reserved names; never edit 0001/0002).

Global rules for v3: zero runtime deps in `worker/`, WebCrypto only; `.ts` imports in worker/lib/tests; only erasable
TS; money = `cost_minor` + `currency` from `settings.currency`; dates from `todayIn(settings.timezone)`; tests never
touch the network (inject `fetch`); health TimedItem titles are generic unless `show_details = 1` and the real title is
never the fallback; the TMDB token never reaches the browser and is never logged; the PRF output and raw master-key
bits never leave the browser and the vault passphrase always works. TMDB attribution, verbatim: "This product uses
the TMDB API but is not endorsed or certified by TMDB." and "Streaming data by JustWatch".

## Core v3 (architect, Task 0) — implemented
`shared/types.ts`:
```ts
export type ModuleName = 'finance' | 'vault' | 'reminders' | 'gifts' | 'upkeep';
// TimedKind += 'upkeep_due' | 'renewal_due'
// Settings += lockAfterMinutes: number            (integer 1–60, DEFAULT_SETTINGS = 5)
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
export interface PasskeyInfo { id: string; credential_id: string /* v3.1 */; label: string; prf_enabled: boolean; created_at: string; last_used_at: string | null }
export interface PrfEntry { credential_id: string; prf_salt: string; iv: string; wrapped: string }
// NudgeKind += 'upkeep_km_due' | 'upkeep_odometer'
```
`worker/core/auth.ts` (idle-lock sessions):
- Cookie `la_s=v2.<absExp>.<lastActive>.<sig>`, HMAC-SHA256 over `v2.<absExp>.<lastActive>`; HttpOnly, SameSite=Strict,
  Secure on https, Max-Age = seconds to absExp. Absolute limit 30 days.
- `createSessionCookie(env, url, now = Date.now()): Promise<string>` — new session, `lastActive = now`.
- `sessionState(request, env, lockAfterMinutes: number, now = Date.now()): Promise<'ok' | 'locked' | 'none'>` —
  `none` = no cookie, bad signature or past absExp; `locked` = valid but `now − lastActive > limit`, or
  `lastActive > now + 60 000`, or a (validly signed) `v1` cookie. A limit outside integer 1–60 falls back to 5.
- `refreshSessionCookie(request, env, url, now = Date.now()): Promise<string | null>` — same absExp, `lastActive = now`;
  null when the cookie isn't a valid v2 session or was refreshed < 30 s ago. It never unlocks: callers check
  `sessionState` first.
- `isAuthenticated(request, env, lockAfterMinutes = 5, now = Date.now())` — true only for `'ok'`.
- Also exported: `DEFAULT_LOCK_MINUTES = 5`, `lockLimitMinutes(v: unknown): number`, `type SessionState`.
`worker/index.ts`:
- `GET /api/session` → `{ authenticated: boolean, locked: boolean }` (refreshes the cookie when `ok`).
- Every cookie-authenticated `/api/*` call: `'locked'` → `401 { error: 'Locked', locked: true }`; `'none'` →
  `401 { error: 'Please log in' }`; a successful dispatch appends the refreshed `set-cookie`.
- Not affected by the lock: `/api/siri/*` (bearer key), `/calendar/<token>.ics`, push and the Cron job.
  Passkey login routes (Task 8) are public and run before the session check (Task 10 wiring).
- `PUT /api/settings` accepts `lockAfterMinutes` (integer 1–60, else 400).
- `env.ts`: `TMDB_API_KEY?: string` (secret; `npx wrangler secret put TMDB_API_KEY`).
- `public/_headers`: `img-src 'self' data: blob: https://image.tmdb.org`.
- UI: `MODULE_ICON.upkeep` = wrench / teal; nudge icons for `upkeep_km_due`, `upkeep_odometer`.
- Hook points `providers`, `nudgeProviders`, `runScheduled` are unchanged until Task 10 wires the modules.

## Upkeep schedule logic (upkeep-builder, Task 1) — `worker/modules/upkeep-schedule.ts`, `worker/modules/upkeep-templates.ts`
- `advanceAfterDone(item: Pick<UpkeepItem, 'interval_months' | 'interval_km'>, doneOn: ISODate, odometerKm: number | null): { next_due_date: ISODate | null; next_due_km: number | null }` — date = `addMonthsClamp(doneOn, interval_months)`; km = `odometerKm + interval_km` (null if either is null).
- `advanceFixed(rrule: string, currentDue: ISODate): ISODate` — the first occurrence strictly after `currentDue` (use `expand` from `worker/core/recurrence.ts`, window up to 11 years).
- `dueStatus(item: Pick<UpkeepItem, 'next_due_date' | 'next_due_km' | 'lead_days'>, today: ISODate, odometerKm: number | null): DueStatus` — overdue if `date < today` or `odometer ≥ next_due_km`; due_soon if `date ≤ today + lead_days` or `odometer ≥ next_due_km − 500`; else ok.
- `GENERIC_HEALTH_TITLES: Record<HealthKind | 'none', string>` = appointment/checkup → "Health appointment", vaccine → "Vaccine due", prescription → "Prescription renewal", exam → "Health exam", other/none → "Health reminder".
- `timedTitle(item: Pick<UpkeepItem, 'area' | 'title' | 'health_kind' | 'show_details'>, personName: string | null): string` — health and not show_details → generic; otherwise `title` plus `" — <person>"` when a person is set and show_details is on.
- `validateItem(fields): string | null` — error message or null. Rules: after_done needs interval_months or interval_km; interval_km only when the asset is a vehicle; fixed needs fixed_rrule + next_due_date; once needs next_due_date; health needs area 'health' with person_id nullable; lead_days 0–90.
- `TEMPLATES: UpkeepTemplate[]` — exactly the spec appendix list, keys like `home.ac_filter`, `car.oil`, `car.ipva`, `health.dentist`, `health.prescription`.

## Upkeep API, providers, renewals (upkeep-builder, Task 2) — `migrations/0007_upkeep.sql`, `worker/modules/upkeep.ts`
Consumes Task 1; `collectItems`, `expandItems`, `makeItem`, `nineAm` from `worker/core/timed-items.ts`. Produces:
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
- Odometer lower than the last reading → 400 "Odometer can't go down (last reading N km)"; the asset is unchanged.
- Finance `subscription_renewal` is **excluded** from Renewals.

## Upkeep UI (upkeep-builder, Task 3) — `app/upkeep/page.tsx` (`?area=home|car|health`, inside `<Suspense>`), `app/upkeep/item/page.tsx` (`?id=`), `app/renewals/page.tsx`
- Uses `components/ui.tsx` (Group, Row, PageHeader, Segmented, …) and `lib/api.ts`; amounts typed as text → `lib/money.ts` → minor units.
- Home & Car segments; groups by asset; status pill (red overdue / orange due soon / grey ok); "in 12 days" / "at 50.000 km";
  **Done** sheet (date default today, cost, km for vehicles, notes; "Repeat on" for `once`); add vehicle/home;
  "Update odometer"; "Start from templates" when an area is empty.
- Health: groups by person ("Me" first, then `/api/people`); add form with person picker, `health_kind`,
  "Show details in calendar" (default off).
- Item page: edit, log list (date · km · cost · notes), delete.
- Renewals: sorted by date, overdue on top in red; deep links by `sourceRef` (`vault` → `/vault?doc=<id>`, `upkeep` → `/upkeep/item?id=<id>`).

## TMDB client (watchlist-builder, Task 4) — `worker/integrations/tmdb.ts`
- `class TmdbError extends Error { status: number }`
- `searchTitles(token: string, q: string, fetchImpl: typeof fetch = fetch): Promise<TmdbSearchResult[]>` — `GET https://api.themoviedb.org/3/search/multi?query=<q>&language=pt-BR&include_adult=false&page=1`, header `Authorization: Bearer <token>`, `AbortSignal.timeout(8000)`; keep `media_type` movie|tv; max 20; title = `title ?? name`; year from `release_date ?? first_air_date`.
- `getDetails(token, media: 'movie' | 'tv', tmdbId: number, fetchImpl = fetch): Promise<Pick<WatchItem, 'title' | 'original_title' | 'year' | 'poster_path' | 'genres' | 'providers'>>` — `/3/<media>/<id>?language=pt-BR&append_to_response=watch/providers`; providers from `["watch/providers"].results.BR` across `flatrate | free | ads | rent | buy`, deduplicated by id, keeping the first type in that order.
- `getProviders(token, media, tmdbId, fetchImpl = fetch): Promise<WatchProvider[]>` — `/3/<media>/<id>/watch/providers`, same BR rule.
- Errors: 401 → `TmdbError(503, 'TMDB rejected the API key')`; other non-2xx/timeouts → `TmdbError(502, 'TMDB is not responding right now')`. Never include the token in messages.

## Watchlist API + refresh (watchlist-builder, Task 5) — `migrations/0008_watchlist.sql`, `worker/modules/watchlist.ts`
Consumes Task 4. Produces:
- Table `watchlist` per the spec (`genres_json`, `providers_json` TEXT; `UNIQUE(tmdb_id, media)`; `rating` CHECK 1–5).
- `export function register(router: Router, deps: { fetch?: typeof fetch } = {}): void`:
  `GET /api/watchlist?status=` → `{ items: WatchItem[] }` (watched sorted by `watched_on` desc, others by `added_at` desc);
  `GET /api/watchlist/search?q=` (q 2–100 chars) → `{ results }`. Without `TMDB_API_KEY` → 503 "Add the TMDB_API_KEY secret to search TMDB. You can still add titles by name.";
  `POST /api/watchlist` `{ tmdb_id, media }` (fetches details) or `{ title, media, year? }` (manual) → 201 `{ item }`; duplicate tmdb → 409 "Already on your list";
  `PUT /api/watchlist/:id { status?, rating?, watched_on?, progress?, notes? }` — status → `watched` without `watched_on` sets today; rating null or 1–5;
  `DELETE /api/watchlist/:id`; `POST /api/watchlist/:id/refresh` (providers now).
- `export async function refreshStaleProviders(env: Env, now: Date, fetchImpl: typeof fetch = fetch, limit = 5): Promise<{ refreshed: number }>` — status want/watching, tmdb_id set, `providers_checked_on` null or ≤ today − 7, oldest first. It returns `{ refreshed: 0 }` without a key and never throws (it catches per item).
- TMDB down / slow / key revoked → search 502/503 with a plain message; add-by-name still works; the cron refresh never throws out of `runScheduled`.

## Watchlist UI (watchlist-builder, Task 6) — `app/watchlist/page.tsx`
- Segments **Want · Watching · Watched**. Phone: list row with poster `https://image.tmdb.org/t/p/w185<poster_path>` (grey box when null), title, year, first 3 provider names. ≥ 900px: poster grid (`w342`).
- "+" opens a search sheet (debounced 400 ms); tap a result to add; on 503 show the message and an "Add by name" form.
- Detail sheet: status, star rating, watched date, progress (series only, placeholder "S2E5"), notes, providers grouped "Stream / Rent / Buy", refresh, delete.
- Footer, verbatim: "This product uses the TMDB API but is not endorsed or certified by TMDB." and "Streaming data by JustWatch".

## CBOR + WebAuthn verification (vault-builder, passkeys brief, Task 7) — `worker/integrations/cbor.ts`, `worker/integrations/webauthn.ts`
- `decodeCbor(bytes: Uint8Array): unknown` and `decodeCborPrefix(bytes: Uint8Array): { value: unknown; length: number }` — major types 0–5 and 7 (false/true/null/undefined), definite lengths only, maps → `Map<number | string, unknown>`, byte strings → `Uint8Array`. Throws on indefinite lengths, floats, tags, nesting depth > 16, or trailing bytes (`decodeCbor` only).
- `parseAuthData(bytes: Uint8Array): { rpIdHash: Uint8Array; up: boolean; uv: boolean; signCount: number; credentialId?: Uint8Array; publicKey?: Map<number, unknown> }`
- `coseToJwk(cose: Map<number, unknown>): { jwk: JsonWebKey; alg: -7 | -257 }` — EC2 P-256 (kty 2, crv 1) and RSA (kty 3); anything else throws "Unsupported key type".
- `derToRawEcdsa(der: Uint8Array): Uint8Array` → 64 bytes (r‖s left-padded/trimmed to 32).
- `verifyRegistration(input: { attestationObject: string; clientDataJSON: string; expectedChallenge: string; expectedOrigins: string[]; rpId: string }): Promise<{ credentialId: string; jwk: JsonWebKey; alg: -7 | -257; signCount: number }>` (base64url inputs/outputs).
- `verifyAssertion(input: { authenticatorData: string; clientDataJSON: string; signature: string; expectedChallenge: string; expectedOrigins: string[]; rpId: string; jwk: JsonWebKey; alg: -7 | -257; storedSignCount: number }): Promise<{ signCount: number }>`.
- Checks, each with its own error message: `type` (`webauthn.create` / `webauthn.get`), challenge equality, origin ∈ expectedOrigins, rpIdHash = SHA-256(rpId), UP and UV set, signature over `authData ‖ SHA-256(clientDataJSON)`, sign count (when both stored and new are non-zero, new must be > stored).

## Passkey routes + Face ID login (vault-builder, passkeys brief, Task 8) — `migrations/0009_passkeys.sql`, `worker/integrations/passkeys.ts`
Consumes Task 7 and `createSessionCookie` (Core v3). Produces:
- Tables `passkeys(id, credential_id UNIQUE, public_key_jwk, alg, sign_count, label, prf_enabled, created_at, last_used_at)` and `webauthn_challenges(id, challenge, purpose 'register'|'login', expires_at)`.
- `export function register(router: Router): void` (session required): `POST /api/passkeys/register/options` → `{ challenge_id, options }` (rp `{ id: url.hostname, name: 'Life Admin' }`, user id = constant base64url of SHA-256("life-admin-single-user"), user name "Life Admin", ES256 + RS256, `residentKey: 'required'`, `userVerification: 'required'`, `attestation: 'none'`, `excludeCredentials` = existing, `extensions: { prf: {} }`); `POST /api/passkeys/register/verify { challenge_id, credential, label, prf_enabled }` → 201 `{ passkey: PasskeyInfo }`; `GET /api/passkeys` → `{ passkeys: PasskeyInfo[] }`; `PUT /api/passkeys/:id { label }`; `DELETE /api/passkeys/:id` (also deletes `vault_meta` key `prf:<credential_id>`).
- `export async function handlePublic(request: Request, env: Env, url: URL): Promise<Response | null>` for `POST /api/login/passkey/options` → `{ challenge_id, options: { challenge, rpId, userVerification: 'required', timeout: 60000 } }` and `POST /api/login/passkey/verify { challenge_id, credential }` → 200 with a session `set-cookie`, updating `sign_count`/`last_used_at`. Any failure → 401 "Face ID sign-in failed" after a 400 ms delay. Returns `null` for other paths.
- Challenges: 32 random bytes, single-use (`DELETE … RETURNING`), 5-minute expiry, expired rows purged on each options call. `expectedOrigins = [url.origin, env.DEV_ALLOWED_ORIGIN].filter(Boolean)`.

## Vault PRF unlock + Security page (vault-builder, passkeys brief, Task 9) — `lib/vault-crypto.ts`, `worker/modules/vault.ts`, `app/vault/page.tsx`, `lib/passkey-client.ts`, `app/security/page.tsx`
- `lib/vault-crypto.ts`: `deriveMasterBits(passphrase: string, setup): Promise<Uint8Array>` (PBKDF2 `deriveBits` 256, same parameters as `unlockVault`; verifies the check value first, throws "Wrong passphrase"); `importMasterKey(bits: Uint8Array): Promise<CryptoKey>` (AES-GCM, **non-extractable**); `wrapMasterBits(bits: Uint8Array, prfOutput: ArrayBuffer, vaultSalt: string, credentialId: string, prfSalt: string): Promise<PrfEntry>`; `unwrapWithPrf(entry: PrfEntry, prfOutput: ArrayBuffer, vaultSalt: string): Promise<CryptoKey>`. The wrapping key = HKDF-SHA256(prfOutput, salt empty, info `"life-admin vault prf v1"`) → AES-GCM; AAD = `"prf-v1:" + vaultSalt + ":" + credentialId`. Callers `fill(0)` the bits after use.
- `worker/modules/vault.ts`: `GET /api/vault/setup` must return **only** the setup keys (`salt`, `iterations`, `check_iv`, `check_ct`) — not `prf:*` rows. `GET /api/vault/prf` → `{ entries: PrfEntry[] }`; `PUT /api/vault/prf/:credentialId` (the credential must exist in `passkeys` → else 404; fields are base64 with sane max lengths) stores JSON under `prf:<credentialId>`; `DELETE /api/vault/prf/:credentialId`.
- `lib/passkey-client.ts` (browser): `registerPasskey(label: string): Promise<PasskeyInfo>`, `loginWithPasskey(): Promise<void>`, `prfForVault(entries: PrfEntry[]): Promise<{ credentialId: string; output: ArrayBuffer } | null>` (uses `extensions.prf.evalByCredential`, local random challenge, `userVerification: 'required'`; null when there's no PRF result), and the pure helpers `b64urlToBytes`, `bytesToB64url`, `toCreationOptions(json)`, `toRequestOptions(json)`.
- Vault screen: when entries exist, "Unlock with Face ID" comes first and "Use passphrase instead" is always visible. After a passphrase unlock with a PRF-capable passkey and no entry, offer "Use Face ID for the vault next time" (`deriveMasterBits` → `prfForVault` → `wrapMasterBits` → PUT). A PRF failure or unwrap failure falls back silently to the passphrase form with the message "Face ID couldn't unlock the vault — use your passphrase". The key is dropped on app lock (window event `life-admin:lock`, emitted by the app shell in Task 10).
- Security page: list passkeys (label, created, last used, "Vault" badge if a PRF entry exists), "Add Face ID passkey", rename, remove (confirm), "Lock after" minutes setting (1–60) saved via `PUT /api/settings { lockAfterMinutes }`.

## Integration (architect, Task 10 — after QA approves 1–9; merge order upkeep → watchlist → passkeys)
- `providers` += `upkeep.provider`; `nudgeProviders` += `upkeep.nudgeProvider`; `upkeep.register(r, providers)`,
  `watchlist.register(r)`, `passkeys.register(r)`; `passkeys.handlePublic` before the session check; `runScheduled`
  gains `watchlist.refreshStaleProviders(env, now)` (reported as `watchlist`).
- Nav (`NAV_EXTRA`): Home & Car, Health, Renewals, Watchlist before Apple Calendar; Security before Settings.
  Home "Due soon" card; lock screen + "Sign in with Face ID" in the app shell; `lib/api.ts` handles `locked: true`.

## v3.1 amendments (architect, Task 10 integration)
- `PasskeyInfo` gains `credential_id: string` (required). It is the WebAuthn credential id (base64url) — public, not a
  secret — so the Security and Vault screens can match passkeys to vault PRF entries. Every `/api/passkeys*` response
  carries it.
- `GET /api/upkeep/items/:id` → `{ item: UpkeepItemView }` (404 when unknown) — used by `app/upkeep/item`.
- `lib/passkey-client.ts` additions (Safari user-gesture rule: no awaited fetch inside the tap before
  `navigator.credentials.*`):
  - `interface Prepared { challenge_id: string; options: unknown; fetchedAt: number }` — options fetched ahead of the tap
    (reused while younger than 4 minutes; server challenges live 5).
  - `prepareRegistration(): Promise<Prepared>` (`POST /api/passkeys/register/options`),
    `prepareLogin(): Promise<Prepared>` (`POST /api/login/passkey/options`).
  - `registerPasskey(label: string, prepared?: Prepared): Promise<PasskeyInfo>`,
    `loginWithPasskey(prepared?: Prepared): Promise<void>` — fall back to fetching options when `prepared` is missing or stale.
  - `prfForVault(entries: PrfEntry[], freshSalt?: Uint8Array)` — with no entries, `freshSalt` evaluates PRF for a new
    enrolment (the caller stores that salt in the entry).
- Window event `life-admin:lock` (no detail): dispatched by the app shell whenever the app locks (idle 401
  `locked: true`, or back to the foreground after more than `settings.lockAfterMinutes` since the last API activity).
  The shell also clears the vault key itself; screens holding secrets (vault) listen and drop them.
- `runScheduled` returns `{ rates, push, watchlist }`; `watchlist` = `{ refreshed }` or `{ error: 'failed' }`.
- Push deep links: upkeep alerts open `/upkeep/item?id=<entityId>`; upkeep nudges open `/upkeep?area=car`.
- `/vault?doc=<id>` opens that document after the vault is unlocked (Renewals deep link).
- TMDB (`worker/integrations/tmdb.ts`): `searchTitles(token, q, fetchImpl?, language = 'pt-BR')` and
  `getDetails(token, media, tmdbId, fetchImpl?, language = 'pt-BR')` take an optional text language, validated
  (`^[a-z]{2,3}(-[A-Za-z]{2,4})?$`, anything else → pt-BR); the watchlist passes `settings.locale`. The streaming
  provider region stays **BR** regardless of language. `getProviders` is unchanged.
- Watchlist `PUT /api/watchlist/:id`: moving a title out of Watched clears `watched_on` unless the request sends one.
- Passkey login challenges are **stateless**: `challenge_id = base64url("<challenge>.<expMs>") + "." +
  base64url(HMAC-SHA256(SESSION_SECRET, "webauthn-login:" + payload))`, valid 5 minutes, so the public options route
  never writes to D1. Single use is recorded only **after** the assertion signature verifies, as a `login_used` marker
  row in `webauthn_challenges` (expiry grace +120 s; expired markers purged on each use). A reused challenge → 401
  "Face ID sign-in failed". Register challenges are unchanged (stored rows, `DELETE … RETURNING`).
- Upkeep Done / create rules (adds to Task 2):
  - A back-dated Done (earlier than the asset's last odometer reading) on an item with `interval_km` and no
    `odometer_km` → 400 "Enter the km reading from <date> for this item".
  - Create or template apply with a past `last_done_on` (before the last odometer reading) and no km → `next_due_km =
    asset odometer + 500` (due soon), never a km in the past.
  - Archiving an asset (`DELETE /api/upkeep/assets/:id`) archives its active items.
  - `PUT /api/upkeep/items/:id` accepts the item's own (now archived) `asset_id`; any other archived asset → 400.
  - `app/upkeep/shared.tsx`: `fmtKm(km, locale = 'pt-BR')` and `dueText(item, today, locale = 'pt-BR')`; callers pass
    `settings.locale` (Home "Due soon" included).
- `refreshSessionCookie(request, env, url, lockAfterMinutes, now?)`: re-issues the cookie once lastActive is at least
  min(30 s, idle limit / 10) old, so a 1-minute limit never locks after ~30 s of real idleness.
- `lib/api.ts`: `setUnauthorizedHandler(fn: (locked: boolean) => void)` — `locked` is true for a `401 { locked: true }`;
  `lastApiActivity(): number` is the time of the last successful API response.

## Contract change log
- v3.1 — Task 10 amendments above (`PasskeyInfo.credential_id`, item route, passkey-client prepare API, lock event).
- v3.1 (PR review) — idle refresh min(30 s, limit/10); TMDB `language` from settings.locale (region BR); watchlist
  leaving Watched clears `watched_on`; stateless HMAC login challenges with post-verify `login_used` markers; upkeep
  back-dated km Done, past `last_done_on` km default, asset archive cascade, own archived asset on PUT; locale-aware km.
- v3 — upkeep (hubs, renewals view, `upkeep` module, `upkeep_due`/`renewal_due` TimedItems, `upkeep_km_due`/
  `upkeep_odometer` nudges), watchlist (TMDB, `TMDB_API_KEY` secret), passkeys + PRF vault unlock, idle-lock sessions
  (`v2` cookie, `Settings.lockAfterMinutes` default 5, `/api/session` → `{authenticated, locked}`).

---

# v4 — Status: built v4.2 (2026-12-01)

New features: the Sunday **weekly review** with a goal-first **weekly allowance**, **Month / Year in review**, **pets**
(people with `kind = 'pet'`) in Gifts and the Health hub, a **Português** UI option and a per-device
**System / Light / Dark** appearance. Spec: `docs/superpowers/specs/2026-11-30-reviews-allowance-pets-design.md`.
Plan (tasks referenced below): `docs/superpowers/plans/2026-12-01-reviews-allowance-pets-i18n.md`.
Source of truth for API shapes: `shared/types.ts` (v4 section). Builders never edit it; ask the architect.
Migration: `0010_v4.sql` (architect; the only v4 migration). Batch A: Tasks 1–4 · batch B: Tasks 5–8 · Task 9 integrates.

Global rules for v4: money = integer minor units + ISO currency, never floats (the allowance uses integer floor
division per month); timezone from `settings.timezone`, number format from `settings.locale`, **UI words from
`settings.uiLanguage`** (`'en' | 'pt-BR'`, default `'en'`); zero runtime deps in `worker/`; `.ts` imports in
worker/lib/tests/scripts; erasable TS only; no `dangerouslySetInnerHTML` for user data; `useSearchParams` inside
`<Suspense>`. Week = Monday–Sunday local; a week belongs to the month of its Monday; carry resets each month. Review
push texts contain **no amounts**. Health real titles stay generic unless `show_details = 1`; pet items default to
`show_details = 1` and use "Pet care" / "Cuidados do pet" when it's off. **No change to the `upkeep_items.health_kind`
CHECK** (pet treatments use `'other'`). Every translated screen passes `node scripts/check-i18n.ts <paths>`; Portuguese
is natural Brazilian Portuguese, not literal. API validation errors and Siri replies stay English (non-goal).
`npm run check` and `npx next build` pass at the end of every task.

## Core v4 (architect, Task 0) — implemented
`shared/types.ts`:
```ts
export type UiLanguage = 'en' | 'pt-BR';
// Settings += uiLanguage: UiLanguage; allowanceCushionMinor: Minor; reviewHour: number; showAllowanceOnHome: boolean;
//   DEFAULT_SETTINGS: 'en', 0, 18, true
// Person += kind: 'person' | 'pet'; species: string | null;
// NudgeKind += 'review_week' | 'review_month' | 'review_year';
export interface AllowanceLine { label_key: string; label_vars?: Record<string, string>; amount_minor: Minor }
export interface Allowance { week_start: ISODate; week_end: ISODate; month: MonthKey; income_minor: Minor | null; committed: AllowanceLine[]; free_month_minor: Minor | null; base_minor: Minor | null; carry_minor: Minor; available_minor: Minor | null; spent_minor: Minor; left_minor: Minor | null; status: 'ok' | 'no_income' | 'over_committed'; gap_minor: Minor }
export interface ForecastWarning { tight_date: ISODate | null; tight_balance_minor: Minor | null; import_age_days: number | null; stale_accounts: string[] }
export interface WeekReview { start: ISODate; end: ISODate; result: Allowance; next: Allowance; by_category: { category: string; spent_minor: Minor }[]; budgets: BudgetStatus[]; warning: ForecastWarning; goals: { id: string; name: string; progress: number; status: GoalPlan['status']; deposit_this_month_minor: Minor }[]; next7: (AgendaItem & { no_gift_idea?: boolean })[]; tidy: { uncategorised: Transaction[]; uncategorised_count: number; unmatched_bills: { id: string; payee: string; due: ISODate }[] }; watched: { id: string; title: string }[]; reviewed_at: string | null }
export interface MonthReview { month: MonthKey; spent_minor: Minor; income_minor: Minor; saved_minor: Minor; top_categories: { category: string; spent_minor: Minor }[]; weeks_within: number; weeks_total: number; budgets_over: string[]; goals: { id: string; name: string; progress: number; status: GoalPlan['status'] }[]; upkeep_done: { title: string; area: UpkeepArea; owner: string | null; done_on: ISODate }[]; watched: { id: string; title: string; rating: number | null }[]; birthdays: { person: string; date: ISODate; gift_given: boolean }[]; reviewed_at: string | null }
export interface YearReview { year: string; spent_minor: Minor; income_minor: Minor; saved_minor: Minor; months: { month: MonthKey; spent_minor: Minor; saved_minor: Minor }[]; best_month: MonthKey | null; house_fund: GoalPlanRow[] | null; top_films: { id: string; title: string; rating: number }[]; upkeep_by_area: Record<UpkeepArea, number>; top_categories: { category: string; spent_minor: Minor }[]; reviewed_at: string | null }
```
Migration `migrations/0010_v4.sql`:
- `ALTER TABLE people ADD COLUMN kind TEXT NOT NULL DEFAULT 'person' CHECK (kind IN ('person','pet'))`;
  `ALTER TABLE people ADD COLUMN species TEXT`.
- `CREATE TABLE review_marks (period TEXT NOT NULL CHECK (period IN ('week','month','year')), key TEXT NOT NULL,
  reviewed_at TEXT NOT NULL, PRIMARY KEY (period, key))` — key: week = Monday `YYYY-MM-DD`, month `YYYY-MM`, year `YYYY`.

Settings (`PUT /api/settings`, `worker/index.ts`): `uiLanguage` ∈ {`en`, `pt-BR`}; `allowanceCushionMinor` an integer
≥ 0; `reviewHour` an integer 0–23; `showAllowanceOnHome` a boolean; otherwise 400. The whole body is validated before
anything is written (one bad field → 400 and nothing saved). `worker/index.ts` exports `UI_LANGUAGES`.

`worker/modules/finance-insights.ts`: `billPattern(b: Pick<Bill, 'match_pattern' | 'payee'>): string` is now
**exported** (and `hasWords(norm, pattern)` already was) for `review-match.ts`. Export only, no logic change; the
finance-builder keeps owning the file. (The spec placed `matchBillPayments` in finance-insights; the plan moved it to
`worker/modules/review-match.ts`, owned by the review-builder — the plan wins.)

### i18n (architect infrastructure; builders fill their own dictionary files)
- `shared/i18n.ts` (the one rule, used by both sides): `type Dict = Readonly<Record<string, string>>`,
  `type TVars = Record<string, string | number>`, `normalizeLanguage(v: unknown): UiLanguage` (anything but `'pt-BR'`
  → `'en'`), `pluralForm(count): 'one' | 'other'` (±1 → one, everything else incl. 0 → other),
  `interpolate(text, vars?)` (`{name}`; unknown placeholders stay visible), and
  `translateFrom(en, pt, lang, key, vars?)`: with a numeric `vars.count` it tries `key_one` / `key_other` before `key`;
  a missing pt key falls back to en; a missing key returns the key.
- Client: `lib/i18n/<module>.ts`, each `export const en = {...} as const; export const pt: Record<keyof typeof en,
  string> = {...}`; every key starts with `<file name>.` (enforced by `tests/i18n.test.ts`, so merged keys never
  collide) and pt uses the same `{placeholders}`. Files: `common` + `shell` (architect), `review`, `upkeep`, `gifts`,
  `money` (money + house), `vault` (vault + security), `watchlist`, `reminders` (reminders + notifications), `calendar`
  (calendar + shortcuts). `lib/i18n/index.ts`: `type Dict = Record<string, string>`, merged `EN` / `PT`, and
  `translate(lang: UiLanguage, key: string, vars?: Record<string, string | number>): string`.
- `components/app-context.tsx`: `type TFunction = (key: string, vars?: Record<string, string | number>) => string`;
  `useT(): TFunction` reads `settings.uiLanguage` (English outside the shell, e.g. the login screen). Changing the
  language re-renders at once, no reload.
- Server: `worker/i18n/<module>.ts` with the same shape (files `common` (architect), `review`, `upkeep`, `gifts`,
  `finance` (finance + goals + house), `vault`, `reminders` (reminders + push), `calendar`), merged by
  `worker/core/i18n.ts`: `tr(settings: Pick<Settings, 'uiLanguage'>, key: string, vars?): string`, same rules.
- `lib/format.ts`: date words follow the UI language — `setDateLanguage(lang)` (called by the app shell whenever
  settings change), `dateLanguage()`, `dateLocale(lang?)` (`'pt-BR'` or `'en-GB'`); `fmtDate(iso, opts?, lang?)`,
  `fmtMonth(key, long?, lang?)`, `relDay(iso, today, lang?)` take an optional `lang` (default = the shell's language,
  English until set), so existing callers keep working. `relDay` uses `common.today` / `common.tomorrow`.
- `scripts/check-i18n.ts <files or dirs...>` (TypeScript compiler API, dev-only): exits 1 listing `file:line` for JSX
  text nodes matching `/[A-Za-z]{2,}/`, `{'literal'}` children, and `title | label | placeholder | aria-label` string
  literals with letters (`="..."` or `={'...'}`). Allowlist `scripts/i18n-allow.txt` (brand names; architect-owned). A
  line containing `i18n-ignore` (or after a line with `i18n-ignore-next-line`) is skipped — only for wording that must
  stay verbatim (TMDB / JustWatch attribution). Exported for tests: `checkSource(file, source, allow): Finding[]`,
  `checkPaths(paths, allow?)`, `loadAllowList(path?)`. Not part of `npm run check` until Task 9.

### Theme (per device)
- `lib/theme.ts`: `type ThemeChoice = 'system' | 'light' | 'dark'`, `THEME_KEY = 'la:theme'`, `THEME_COLORS`,
  `THEME_SCRIPT` (inline, pre-paint: `try { var t = localStorage.getItem('la:theme'); if (t === 'light' || t ===
  'dark') document.documentElement.dataset.theme = t } catch (e) {}`), `getTheme(): ThemeChoice` and
  `setTheme(t: ThemeChoice)` (try/catch; `'system'` removes the key), `applyTheme(t)`, `syncThemeColor()` (both
  `<meta name="theme-color">` tags get the forced colour, or their own colour back for System).
- `app/layout.tsx` renders `THEME_SCRIPT` in `<head>` (constant script, never user data); `<html suppressHydrationWarning>`.
- `app/globals.css`: dark tokens under `@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) {...} }`
  and under `:root[data-theme="dark"] {...}` (keep the two blocks identical); same for the `.seg button.on` dark rule;
  `color-scheme` forced per data-theme. Any new component-level dark rule must use both selectors.
- Settings page: **Appearance** (System / Light / Dark, this device) and **Language** (English / Português, saved
  at once via `PUT /api/settings { uiLanguage }`), all words through `lib/i18n/shell.ts`.

## Review module (review-builder, Task 1 — batch A) — `worker/modules/review-match.ts`, `review-allowance.ts`, `review.ts`, `app/review/page.tsx`
Consumes: `billPattern`, `hasWords` (finance-insights), `normalizePayee`, `listBills`, `budgetStatuses`,
`buildForecast`, `computePlan`, `storedCdi` (goals), `collectItems` / `expandItems` (core), `tr`, `useT`. Fills
`lib/i18n/review.ts`, `worker/i18n/review.ts`. Produces:
- `matchBillPayments(bills: Bill[], txs: { id: string; date: ISODate; amount_minor: Minor; payee: string | null }[],
  from: ISODate, to: ISODate): { matched: Set<string>; unmatched: { id: string; payee: string; due: ISODate }[] }`.
  For each non-income bill occurrence due in [from−12, to] (±30 days for yearly), pick at most one tx: the payee
  matches the pattern, the date is within the window, `|amount| ∈ [0.75, 1.25] × bill.amount` (integer maths:
  `4·|a| ≥ 3·b && 4·|a| ≤ 5·b`), nearest date first, then nearest amount. A tx is never matched twice.
- `monthCommitments(env, settings, month): Promise<{ income_minor: Minor | null; lines: AllowanceLine[];
  committed_minor: Minor }>`: monthly bills and subscriptions; yearly bills as `floor(amount/12)`; yearly income as
  `floor(amount/12)`; per active goal `computePlan(goal, contributions with month < M, M, cdi)
  .needed_per_month_from_now_minor`. Income falls back to `settings.monthlyIncomeMinor`, else null.
- `allowanceFor(env, settings, weekStart: ISODate): Promise<Allowance>`: base = Σ over the week's months of
  `floor(free(M) × daysOfWeekIn(M) / daysInMonth(M))`; carry from the earlier weeks of the same month; spent = −Σ
  amounts of expense-category txs in the week, not matched; status `no_income` when income is null (base, available
  and left null); `over_committed` when free < 0 (base 0, `gap_minor` = −free).
- `register(router: Router, providers: TimedItemProvider[])`: `GET /api/review/week?start=` → `WeekReview`,
  `GET /api/review/month?month=` → `MonthReview`, `GET /api/review/year?year=` → `YearReview`;
  `POST|DELETE /api/review/:period/:key/done`; `GET /api/review/allowance` → `{ allowance: Allowance }` (current week,
  for the Home card).
- `nudgeProvider: NudgeProvider`: ids `review:week:<monday>` (Sunday ≥ `reviewHour` local, until marked or the week
  after ends), `review:month:<YYYY-MM>` (1st ≥ 09:00, for 7 days), `review:year:<YYYY>` (1 Jan ≥ 10:00, for 14 days);
  kinds `review_week` / `review_month` / `review_year`; push true; titles from `tr(settings, 'review.push.week' | …)`,
  no amounts.
- `app/review/page.tsx`: Week · Month · Year segments, ‹ › period navigation, allowance card with a "why this number?"
  sheet listing `committed` lines, tidy rows re-categorised via the existing transaction PUT, "Mark reviewed". `useT()`
  only, no literal text.

## Pets in the Health hub + upkeep in Português (upkeep-builder, Task 2 — batch A) — `worker/modules/upkeep*.ts`, `app/upkeep/**`, `app/renewals/**`
Fills `lib/i18n/upkeep.ts`, `worker/i18n/upkeep.ts`. Produces:
- `timedTitle(item, owner: { name: string; kind: 'person' | 'pet' } | null, settings): string`: a pet item with
  show_details off → `tr('upkeep.generic.pet')` ("Pet care" / "Cuidados do pet"); a health item →
  `tr('upkeep.generic.<health_kind|none>')`; show_details on → `"<owner>: <title>"` for pets, `"<title> — <owner>"` for
  people. Every caller updated (provider, renewals, review via import).
- Pet templates in `TEMPLATES` (keys `pet.dog.v10`, `pet.dog.rabies`, `pet.dog.flea` (1 m), `pet.dog.deworm` (3 m),
  `pet.dog.checkup` (12 m), `pet.cat.v4`, `pet.cat.rabies`, `pet.cat.deworm`, `pet.cat.checkup`, `pet.other.checkup`),
  each `area 'health'`, `health_kind` vaccine/other/checkup, and a new template field `for: 'person' | 'pet'`. Apply
  rejects a pet template for a person and the reverse (400). For a pet owner, templates are filtered by
  `people.species` (dog / cat / other). Template titles become i18n keys.
- A new item for a pet defaults to `show_details = 1`. Health hub grouping: "Me", then people, then pets (🐾 + name).

## Pets in people + gifts in Português (gifts-builder, Task 3 — batch A) — `worker/modules/gifts.ts`, `app/gifts/**`
Fills `lib/i18n/gifts.ts`, `worker/i18n/gifts.ts`. Produces:
- `/api/people` POST/PUT accept `kind` (`'person' | 'pet'`, default `'person'`; anything else 400) and `species`
  (≤ 30 chars, only when the kind is pet, else stored null). GET returns both.
- Occasion TimedItem titles through `tr` ("Thor's birthday" / "Aniversário de Thor").
- Gift screens: a 🐾 badge for pets; "This is a pet" toggle with a species choice (Dog / Cat / Other).

## Money and house in Português (finance-builder, Task 4 — batch A) — `app/money/**`, `app/house/**`, `components/goal-form.tsx`, `worker/modules/finance*.ts`, `goals.ts`, `house.ts`
Fills `lib/i18n/money.ts`, `worker/i18n/finance.ts`. Nudge titles/bodies, "Card bill", goal deposit TimedItem titles
through `tr`; bill names stay user text. Tests: `finance nudge titles in pt-BR` (budget_over, low_balance,
subscription_suggest); `goal deposit TimedItem title in pt-BR`.

## Vault and security in Português (vault-builder, Task 5 — batch B)
`app/vault/**`, `app/security/**`, `lib/passkey-client.ts` messages, vault TimedItem titles ("Passport expires" →
"Passaporte vence"); fills `lib/i18n/vault.ts`, `worker/i18n/vault.ts`. Tests: `doc expiry title in pt-BR`,
`check-i18n app/vault app/security`.

## Watchlist in Português (watchlist-builder, Task 6 — batch B)
`app/watchlist/**`, fills `lib/i18n/watchlist.ts`. The TMDB / JustWatch attribution lines stay verbatim in English
(mark them `i18n-ignore`). Test: `check-i18n app/watchlist`.

## Reminders and notifications in Português (reminders-builder, Task 7 — batch B)
`app/reminders/**`, `app/notifications/**`, push payload texts in `worker/integrations/push.ts` through `tr`; fills
`lib/i18n/reminders.ts`, `worker/i18n/reminders.ts`. Test: `push payload title follows uiLanguage`.

## Calendar and shortcuts screens in Português (calendar-sync-builder, Task 8 — batch B)
`app/calendar/**`, `app/shortcuts/**`, fills `lib/i18n/calendar.ts`; ICS calendar name / `X-WR-CALNAME` via
`worker/i18n/calendar.ts`. Test: `ICS calendar name in pt-BR`. Siri replies stay English.

Each of Tasks 1–8 ends with `npm run check && npx next build && node scripts/check-i18n.ts <their paths>` passing.

## Integration (architect, Task 9 — after QA approves Tasks 1–8)
- Wiring: `review.register(r, providers)`; `nudgeProviders += review.nudgeProvider`; `push.ts` deep link `review:*` →
  `/review?period=week|month|year&key=…`.
- Home: allowance card from `GET /api/review/allowance` when `showAllowanceOnHome` ("R$ 420 left this week" + "of
  R$ 650", links to `/review`; `no_income` → set your income). More: "Weekly review" row. Shell, Home, More, Settings
  and shared components translated (`lib/i18n/shell.ts`, `common.ts`).
- Settings: monthly income (existing), allowance cushion, review hour, show allowance on Home.
- `package.json` `check`: `tsc --noEmit && node scripts/check-i18n.ts app components && node --test …`.
- Tests: `nudge titles follow uiLanguage`; `review push deep link`; `allowance endpoint behind the lock`.

## v4.1 amendments (architect, Task 9 integration) — recording what builders and QA changed
Source of truth: `shared/types.ts`; the local duplicates (`*Out` in `worker/modules/review.ts`, `*Data` in
`app/review/page.tsx`, `BaseTemplate & { for }` in `worker/modules/upkeep-templates.ts`) are gone.
- Category rows carry their id so the app can translate built-in names:
  `export interface CategorySpend { category_id: string; category: string; spent_minor: Minor }` —
  `WeekReview.by_category`, `MonthReview.top_categories` and `YearReview.top_categories` are `CategorySpend[]`;
  `MonthReview.budgets_over: { category_id: string; category: string }[]` (was `string[]`).
- `MonthReview.upkeep_done[].title` = upkeep's `timedTitle(item, owner, settings)` (review.ts imports it; no local
  privacy adapter): private health items get the per-kind generic title (`upkeep.generic.<health_kind|none>`, e.g.
  "Health exam" / "Exame de saúde"), private pet items "Pet care" / "Cuidados do pet", shown items name the owner
  ("Dentist — Ana", "Thor: V10 vaccine"). `owner` = the person/pet name only for health items with details shown, else
  null. Same words as the calendar and pushes in both languages. (`upkeepDone(env, settings, from, to)` is exported for tests.)
- `UpkeepTemplate.for: 'person' | 'pet'` (required). `GET /api/upkeep/templates?person_id=` filters: no parameter →
  every template; `person_id=` (empty) → "me" (person templates); a person → person templates; a pet → that species'
  pet templates (`dog` / `cat` / anything else `other`); an unknown id → 404. Apply rejects a pet template for a person and the reverse (400).
- `timedTitle(item: Pick<UpkeepItem, 'area' | 'title' | 'health_kind' | 'show_details'>, owner: { name: string; kind:
  'person' | 'pet' } | null, settings: Pick<Settings, 'uiLanguage'>): string` lives in `worker/modules/upkeep-schedule.ts`.
- Category labels: server `categoryLabel(settings, id, name): string` (`worker/modules/finance-insights.ts`, keys
  `finance.cat.<id>`); client `catLabel(t, id, name?): string` (`lib/i18n/money.ts`, keys `money.cat.<id>`). Built-in
  ids are translated, custom categories keep their stored name. Home, Money and Review use them.
- `matchBillPayments` lives in `worker/modules/review-match.ts` (with `matchSpan(bill)`), not in finance-insights.
- Review `register(router: Router, providers: TimedItemProvider[], opts?: { now?: () => Date })` — `opts.now` is a test
  clock. All `/api/review/*` routes sit behind the unlocked cookie session (idle lock → `401 { locked: true }`); Siri
  bearer keys never open them.
- Review month/year nudges name the period that **ended** (`review:month:<previous month>`,
  `review:year:<previous year>`; "November in review is ready" / "A revisão de novembro está pronta"); the week nudge names the week whose Sunday it is (or the previous week until the next
  Sunday).
- Wiring: `review.register(r, providers)` in `worker/index.ts`; `nudgeProviders` = finance, house, upkeep, **review**.
  Push deep links (`worker/integrations/push.ts`): `nudgeUrl(n)` for `review:<week|month|year>:<key>` →
  `/review?period=<period>&key=<key>` (anything malformed → `/review`).
- Client (architect): `lib/nav.ts` (`NAV_MAIN`, `NAV_EXTRA`, `TABS`, `ON_TABS`; `labelKey` i18n keys — pt tabs read
  "Dinheiro" / "Casa", the Watchlist row "Para assistir"; "Weekly review" `/review` in More and the sidebar);
  `lib/allowance-card.ts` `allowanceCard(a: Allowance): AllowanceCardView` (`left` / `over` / `no_income` /
  `over_committed` — never a negative allowance); `lib/ui-language.ts` `loadUiLanguage()` / `saveUiLanguage(lang)`
  (`localStorage['la:lang']`, try/catch) — the shell saves `settings.uiLanguage` whenever settings load or change and
  starts the login / lock screens (and passkey-client messages, via `setDateLanguage`) in it; `<html lang>` follows.
- `app/upkeep/shared.tsx` `dueText(item, today, locale, t?)`: Home passes its `t`.
- Home allowance card (`settings.showAllowanceOnHome`): "R$ 420 left this week" + "of R$ 650" → `/review`;
  `no_income` → "Set your monthly income" → `/settings`; `over_committed` → "R$ 0 left this week" + the monthly gap.
- Settings page: balance cushion (money input → minor units, empty = 0), Sunday review hour (00:00–23:00), show the
  allowance on Home; validated by the server (`PUT /api/settings`).
- `npm run check` = `tsc --noEmit && node scripts/check-i18n.ts app components && node --test …` (also
  `npm run check:i18n`). Login errors: a 401 shows the translated "Wrong password"; other API errors stay English.

## v4.2 amendments (architect, 2026-12-01) — Apple Pay → app via the Shortcuts "Transaction" automation
Frozen for Tasks 1–2 of `docs/superpowers/plans/2026-12-01-wallet-automation.md` (spec
`docs/superpowers/specs/2026-12-01-wallet-automation-design.md`, approved by the user). Owner: calendar-sync-builder
(Siri/Shortcuts brief) — `worker/integrations/shortcuts*.ts`, `app/shortcuts/**`, `lib/i18n/calendar.ts`,
`worker/i18n/calendar.ts`, `tests/shortcuts*.test.ts`. No migration, no `shared/types.ts` change (the reply is the
existing `ShortcutReply`), no `worker/index.ts` change, no new secret. No FinanceKit (native-only, not in Brazil).

`worker/integrations/shortcuts-parse.ts` (pure, no I/O):
```ts
export type WalletAmount = { ok: true; minor: number } | { ok: false; reason: 'missing' | 'invalid' | 'zero' | 'foreign' };
export function parseWalletAmount(input: unknown): WalletAmount;
export function walletAccount(input: unknown): 'acc_card' | 'acc_main' | null;
export function cleanWalletText(input: unknown, max: number): string | null;
```
- `parseWalletAmount` — BRL only, integer minor units, never float multiplication:
  - number: not finite or negative → `invalid`; 0 → `zero`; otherwise `String(n)` must match `/^\d+(\.\d{1,2})?$/`
    (else `invalid`: `1.234`, `0.001`, `1e+21`) and is then parsed (`45.9` → 4590, `1234.56` → 123456);
  - string: trimmed; empty → `missing`; the raw string matching `/US\$|€|£|¥|(^|[^R])\$|\b(?!BRL\b)[A-Z]{3}\b/` →
    `foreign` (any marker other than `R$`: `US$`, `$`, `€`, `£`, `¥`, or a 3-letter ISO code other than `BRL`); then
    `BRL` is removed and the rest goes to `parseAmountToken` (a throw → `invalid`; 0 → `zero`): `"R$ 1.234,56"` (normal
    or no-break space) → 123456, `"R$45.90"` → 4590, `"45,90"` → 4590, `"R$ 0,50"` → 50. The foreign check is
    case-sensitive, exactly as the regex: a lower-case code (`"eur 5,00"`) is not `foreign` and fails parsing as
    `invalid` instead (reply `calendar.wallet.invalid_amount`) — nothing is saved either way;
  - any other type (absent, `null`, boolean, object) → `missing`.
- `walletAccount` — the input is trimmed, lower-cased and accents are stripped first. `undefined`, `null` or `''` →
  `'acc_card'` (the default); `credito` · `credit` · `card` · `cartao` → `'acc_card'`; `debito` · `debit` · `main` ·
  `conta` → `'acc_main'` (so `Crédito`, `cartão`, `débito` match); anything else → `null`.
- `cleanWalletText` — a non-string or an empty result → `null`; otherwise trimmed, inner whitespace collapsed to one
  space, then `.slice(0, max)`. Merchant `max = 120`, card `max = 60`.

`POST /api/siri/wallet` — `worker/integrations/shortcuts.ts`, `router.post('/api/siri/wallet', safe(wallet))`:
- **Auth:** bearer only, like every `/api/siri/*` route (the existing branch in `worker/index.ts`, unchanged): a live
  `api_tokens` key opens it, the session cookie never does, and the idle lock doesn't apply. No key, a revoked key or a
  cookie alone → the existing `401` ShortcutReply `{ ok: false, speech, error }` (English).
- **Body** (JSON object, ≤ 10 KB): `{ amount: string | number; merchant?: string; card?: string; account?: string }` —
  `amount` as Shortcuts formats it (`"R$ 45,90"`, `"R$45.90"`, normal or no-break space) or a JSON number (`45.9`);
  `merchant` = the Wallet merchant; `card` = the Wallet card name; `account` = `credito` | `debito` (the user makes one
  automation per card and sets it).
- **Checks, in order.** Each failure replies HTTP **200** with `ok: false` and saves nothing (only an unexpected
  exception, caught by the shared `safe()`, replies non-200: the `HttpError` status or 500, with its generic English
  speech):
  1. body not a JSON object or over 10 KB → `calendar.wallet.bad_request`;
  2. `parseWalletAmount` → `missing` / `invalid` / `zero` / `foreign` → `calendar.wallet.missing_amount` /
     `invalid_amount` / `zero_amount` / `foreign` (the Wallet glitch "empty merchant, amount 0" ends here);
  3. `walletAccount(account)` is `null` → `calendar.wallet.bad_account`;
  4. the account row is missing or archived → `calendar.wallet.no_account`.
- **Dedupe (automation retries), atomic:**
  - The insert passes `linkedRef = applepay:<accountId>:<minor>:<sha256hex(payee ?? '')>:<floor(now_ms / 180000)>`
    (`transactions.linked_ref` is UNIQUE). A unique-constraint hit → re-select that row and reply as a duplicate.
  - Before inserting, a 180 s lookup still catches retries that cross a slot boundary: a row with the same
    `account_id`, the same `amount_minor` (`-minor`), the same `COALESCE(payee, '')`, `note LIKE 'Apple Pay%'`,
    `deleted_at IS NULL`, `date >= yesterday` (in `settings.timezone`) and `created_at` within the last 180 seconds.
  - Duplicate reply: `ok: true`, `speech = tr(settings, 'calendar.wallet.duplicate', { amount, category })` for that row
    (no allowance sentence), `data.duplicate = true`; nothing is inserted. The same purchase 4 minutes later is a
    second row.
  - Known limitation: two genuine identical purchases on the same account within the window are recorded once; the
    duplicate reply tells the user to add the other one in the app.
  - Accepted leftovers (QA): a soft-deleted row still holds its slot's `linked_ref`, so an identical purchase in the same
    180 s slot replies as a duplicate (its `transaction_id` may point at the deleted row); two overlapping firings that
    straddle a slot boundary can, rarely, save twice.
- **Insert** with `finance.insertTransaction`: `amountMinor = -minor`; `payee = cleanWalletText(merchant, 120)` stored
  verbatim, `null` when empty (`POSTO 7 IPIRANGA`, `99FOOD`, `PADARIA REAL`, `CASA DE CARNES` are kept as sent);
  `categoryId = finance.guessCategory(env, payee ?? '', -minor)`; `date = todayIn(settings.timezone)`;
  `note = 'Apple Pay · <card>'` with `card = cleanWalletText(card, 60)`, or `'Apple Pay'` without a card;
  `linkedRef` as in Dedupe.
- **Reply** (`ShortcutReply`; words in `settings.uiLanguage`, money via `speakMoney(minor, settings)` in `settings.locale`):
  - `speech` = `tr(settings, 'calendar.wallet.saved', { amount: speakMoney(minor), category })`, where `category =
    categoryLabel(settings, categoryId, name)`. Then, when `allowanceFor(env, settings, mondayOf(today))` has status
    `ok`: left ≥ 0 → `' ' + tr(settings, 'calendar.wallet.left', { amount })`; left < 0 →
    `' ' + tr(settings, 'calendar.wallet.over', { amount: |left| })`. Status `no_income` / `over_committed`, or a throw
    from the allowance call → no extra sentence.
  - `data` = `{ transaction_id: string; amount_minor: Minor /* -minor */; category_id: string; account_id: 'acc_card' |
    'acc_main'; duplicate: boolean; left_minor?: Minor }` — `left_minor` is present **only when the allowance status is
    `ok`** (never on a duplicate).
- **Keys** (`worker/i18n/calendar.ts`, `en` + `pt`): `calendar.wallet.saved` (`{amount}`, `{category}`),
  `calendar.wallet.duplicate` (`{amount}`, `{category}`),
  `calendar.wallet.left` (`{amount}`), `calendar.wallet.over` (`{amount}`), `calendar.wallet.missing_amount`,
  `calendar.wallet.invalid_amount`, `calendar.wallet.zero_amount`, `calendar.wallet.foreign`,
  `calendar.wallet.bad_account`, `calendar.wallet.no_account`, `calendar.wallet.bad_request`. pt copy: saved
  "Salvo: {amount} · {category}.", left "Ainda pode gastar {amount} nesta semana.", over "Passou {amount} do limite desta
  semana.", duplicate "Já registrado há pouco: {amount} · {category}. Se foi outra compra, lance no app.",
  zero_amount "O valor veio zerado; nada foi salvo.", foreign "Compra em outra moeda: lance manualmente no app.",
  bad_account "Conta desconhecida: use credito ou debito.", no_account "Não encontrei essa conta no app.";
  missing_amount / invalid_amount / bad_request short, natural pt (en equivalents in `en`).
- **Exception to the v4 rule "Siri replies stay English":** `/api/siri/wallet` replies follow `settings.uiLanguage`
  (the automation shows them as a notification). The other `/api/siri/*` replies, the `safe()` fallback and the `401`
  key reply stay English.
- **Screen** (Task 2): `app/shortcuts/page.tsx` gains an "Apple Pay (Carteira)" section with the plan's numbered
  Shortcuts steps and notes; words via `useT()` (`calendar.*` keys in `lib/i18n/calendar.ts`); the URL and the field
  names (`amount`, `merchant`, `card`, `account`, `credito`, `debito`) stay literal in `<code>`;
  `node scripts/check-i18n.ts app/shortcuts` passes.
- **Tests** (`tests/shortcuts-wallet.test.ts`): `wallet amounts`, `foreign currency is not saved`, `zero or missing
  amount`, `merchant kept verbatim`, `account mapping`, `dedupe window`, `note and category`, `reply speech and
  allowance`, `requires the Siri key`. Existing `/api/siri/expense` tests unchanged.

## Contract change log
- v4.2 — `POST /api/siri/wallet` for the Shortcuts Apple Pay automation ("Transação" / "Carteira" on iOS 26): structured
  body `{ amount, merchant?, card?, account? }`, BRL only (foreign currency not saved), `acc_card` by default, atomic
  dedupe (`applepay:` linked_ref per 180 s slot + 180 s lookup, `calendar.wallet.duplicate` reply), note `Apple Pay · <card>`, `calendar.wallet.*` replies in the UI language with this week's allowance;
  `parseWalletAmount`, `walletAccount`, `cleanWalletText` in `shortcuts-parse.ts`. No migration, no `shared/types.ts`
  or `worker/index.ts` change.
- v4.1 — Task 9 amendments above (`CategorySpend` rows with `category_id`, `budgets_over` objects, upkeep_done via
  `timedTitle`, `UpkeepTemplate.for` + templates filter, label helpers, review `register` opts, review wiring + deep
  links, nav / allowance-card / ui-language client helpers, check-i18n in `npm run check`).
- v4 — reviews (week/month/year, weekly allowance, `review_marks`, `review_*` nudges), pets (`people.kind`/`species`),
  i18n (`uiLanguage`, `shared/i18n.ts`, per-module `lib/i18n/*` + `worker/i18n/*`, `useT`, `tr`, `check-i18n`), per-device
  theme (`lib/theme.ts`, `data-theme`), settings `allowanceCushionMinor` / `reviewHour` / `showAllowanceOnHome`,
  `billPattern` exported from finance-insights; migration `0010_v4.sql`.
