# Contracts — Status: frozen v2 (v1 below, v2 additions at the end)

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

## Contract change log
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
