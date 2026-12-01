# v4 design: Weekly review with weekly allowance, Month and Year in review, Pets

Status: approved · 2026-12-01 (user: "add option to see in portuguese and white mode and implement it all")

## Intent and the why
The user wants the app to help day to day, not only to store things. Three additions:

1. A **weekly review**: a short Sunday check-in that pulls the week together. At its centre is a **weekly
   allowance**: *"how much can I spend this week and still pay every bill and reach all my goals"* (the House fund
   first).
2. **Month in review** and **Year in review**: automatic recaps of money, goals and life admin, built from what the app
   already knows.
3. **Pets**: vaccines, vet visits and treatments in the Health hub, with the pet's birthday on the calendar.

Success means: the user opens the Sunday push, sees one honest number for next week's spending and what's coming
up, sorts the leftovers in a few taps, and marks the week done in under 5 minutes. On the 1st of each month (and
on 1 January) a recap shows how it went.

## Decided by the user
- The weekly budget is a **plan-based weekly allowance** (approach A). Each month,
  income − bills and subscriptions − goal deposits = free money, spread over the weeks. Unspent money carries into
  the next week, and overspending reduces it.
- The **30-day forecast** (real balances) shows only as a **warning** line when money looks tight. It never sets
  the number.
- **Approach 1**: reviews are computed on demand from existing data. No snapshots.
- **Pets are a kind of person** in the existing `people` list.
- **Month and Year** recaps both exist.
- Out: groceries and meals (later, maybe) and the journal (dropped).
- Added at approval: an option to use the app **in Portuguese**, and a **light ("white") / dark mode** choice.

## Goals
- `GET` a week, month or year review with every number already computed, in integer minor units.
- A weekly allowance that is predictable and goal-first, explained line by line in the app ("why this number?").
- A Sunday push, plus a push on the 1st and on 1 January, through the existing nudge and push system.
- "Mark week reviewed", so the Sunday push stops nagging.
- Pets: mark a person as a pet (with a species), use pet care templates, see pet items in the Health hub grouped by
  pet, and see pet birthdays through the existing occasions.

## Non-goals
- Groceries, meal plans, journal and mood.
- Changing how monthly category budgets work. They stay as they are, and the review only shows their status.
- Bank connections. Spending still comes from Nubank/OFX imports and manual entries.
- Siri "how much can I spend this week?". It could come later.
- Stored snapshots of past periods.

## Anti-goals
- An allowance that silently counts something twice. Paying the card bill is a transfer, not spending. Card
  purchases count once, on the purchase date. A bill's payment is already deducted as a bill, so it is not spending
  as well.
- An allowance that looks precise when the data is stale. The review must say how old the last import is.
- Money as floats anywhere.
- Review data (amounts, health titles) leaking into Apple Calendar. Push text stays generic: "Your weekly review
  is ready".

## Constraints
These are unchanged from CLAUDE.md:
- Integer minor units plus currency.
- Timezone and locale come from settings.
- Zero runtime dependencies in the Worker.
- Static export, with client pages.
- `.ts` imports in worker, lib and tests.
- Tests first.
- R$0/month.
- Every dated thing is a TimedItem. Reviews are not dated items; their pushes go through nudges.

## Approaches considered
1. **Compute on demand (chosen).** A new review module reads the other modules' data and builds the summary on
   request. Only "reviewed" marks and allowance settings are stored. Late imports correct past weeks automatically.
2. Snapshots at period end, written by the hourly cron. History would stay frozen, but late bank imports would make
   snapshots wrong, and that happens often because spending arrives with imports.
3. Client-side aggregation. Dropped: the push can't know the numbers, the logic is hard to test, and it needs many
   requests.

Pets: a `kind` on people (chosen) rather than a separate pets table. Birthdays, health items and the calendar then
work with no new structures.

## Design

### Weekly allowance: definitions (module `review`, `worker/modules/review-allowance.ts`, pure functions)
- **Week** = Monday–Sunday in `settings.timezone`. A week belongs to the month of its **Monday**.
- **Income for month M**: the sum of active monthly `kind='income'` bills, **plus yearly income bills spread as 1/12
  per month** (e.g. the 13th salary), the same way yearly bills are spread. *(Builder-check call.)* If there are none,
  `settings.monthlyIncomeMinor`. If neither exists, the allowance is `null`, and the review says "Set your monthly
  income to see your weekly allowance" with a link to Settings.
- **Committed for month M**:
  - monthly bills and subscriptions (`kind` bill or subscription, active);
  - **plus yearly bills spread as 1/12 per month** (set-aside), so January's IPVA doesn't wipe out one month;
  - **plus goal deposits, fixed per month**: for each active goal, the deposit needed **as of the start of month M**:
    `computePlan(goal, contributions dated before M, currentMonth = M).needed_per_month_from_now_minor`. It is the
    "reach all my goals" part: when earlier months fell short, the remaining gap is spread over the remaining months,
    so the deposit rises. Because it only looks at contributions before M, logging this month's deposit never moves
    this month's allowance, and past weeks and months are computed with the figure that applied then. A paused or
    reached goal adds 0. *(Builder-check call.)*
- **Free money for month M** = income − committed. It can be negative. The review then shows "Your plan doesn't fit
  your income this month" plus the gap, and the allowance is 0.
- **Base allowance for a week** = Σ over its 7 days of `free(M_day) / daysInMonth(M_day)`. Integer maths: compute
  per month as `floor(free × days_in_week_in_M / daysInMonth(M))` and sum. This handles weeks that span two months.
- **Spent in a week**: the negated sum of transactions dated in the week whose category `kind = 'expense'`,
  **excluding the payment of each bill or subscription occurrence**: **at most one transaction per occurrence**,
  namely the one whose payee matches the bill pattern (same word rule as the forecast), dated within ±12 days of the
  due date (±30 for yearly), with an amount within ±25% of the bill amount, and nearest to the due date. Other
  purchases from the same payee (e.g. Uber rides beside "Uber One", iFood orders beside a club) still count as
  spending. Implemented once as `matchBillPayments(bills, txs, from, to): Set<txId>` exported from
  `worker/modules/finance-insights.ts` (finance-builder), unit-tested, and used by the review module. A bill whose
  payment can't be matched counts as spent as well as committed. The review then lists it under "To tidy: couldn't
  match <bill> — set its statement name", linking to the bill. *(Builder-check call.)* Refunds (positive expense amounts) reduce spending. Transfers
  (card payment, savings) and income never count. Card purchases count on their purchase date.
- **Carry**: the sum over earlier weeks **of the same month** (by the Monday rule) of `(base − spent)`. Carry resets
  each month, so errors don't pile up.
- **Available this week** = base + carry. **Left** = available − spent so far (it can go negative, shown in red).
- **Explain**: the API returns the parts (income, each committed line, the goal deposits per goal, base, carry,
  spent), so the app can show "why this number?".

### Forecast warning (approach B, as a warning only)
Call `buildForecast(env, settings, 30)`. If `lowest.balance_minor < settings.allowanceCushionMinor` (new setting,
default 0), show "⚠ Your balance gets tight around <date> (<amount>)". If `stale_accounts` is not empty, or the
newest import batch is older than 7 days, show "Last bank import <n> days ago, import now?" with a link to
`/money/import`.

### Weekly review: `GET /api/review/week?start=YYYY-MM-DD`
*(Builder-check call)* The Sunday review **wraps up the week that is ending and previews the next one**:
- `start` defaults to the Monday of the week containing today (on Sunday, the week ending today).
- The payload includes `result` for that week (allowance, spent, left; final once the week ends) and `next` = the
  following week's allowance preview (base + carry from the weeks so far, nothing spent). If the next week starts a
  new month, the preview has carry 0.
- The nudge id and the "reviewed" mark use the **ending week's Monday**.
- The Home card always shows the **current** week (on Monday, the new week).
- Late imports simply update past weeks. The review shows the import age, so the user knows when a week's numbers
  may still change.

Returns `WeekReview`:
- `money`:
  - the allowance (above);
  - spending by category for the week;
  - monthly budget statuses that are `near` or `over` (from `budgetStatuses`);
  - the forecast warning;
  - import freshness.
- `goals`: each active goal's name, progress and status (on_track / behind), and the deposit needed this month.
- `next7`: an agenda of the next 7 days (from the core aggregator) limited to these kinds: bill_due,
  subscription_renewal, goal_deposit, upkeep_due, renewal_due, doc_expiry, occasion, buy_gift_by. Titles come from
  the TimedItems, so they are already privacy-safe. Add a flag `no_gift_idea` on birthdays without an idea.
- `tidy`: the count and first 10 uncategorised transactions (`cat_other` or uncategorised, from the last 30 days).
  Each can be re-categorised in place with the existing transaction PUT.
- `week`: films marked watched this week.
- `reviewed_at` (null until marked).
- `POST /api/review/week/:start/done` stores the mark. `DELETE` removes it.

### Month and Year in review
- `GET /api/review/month?month=YYYY-MM` (defaults to the previous month) returns `MonthReview`:
  - spent (expenses, the same rules as above but for the whole month and including bill payments: "total
    spending");
  - income received;
  - saved = **net savings transfers** (`cat_savings` money moved out minus money moved back, from the bank data,
    which is the source of truth). Goal contributions are *not* added: they are usually the same money and are shown
    only as goal progress. *(Builder-check call.)*
  - top 5 categories;
  - weeks within allowance (n of m);
  - budgets over;
  - each goal's progress at month end;
  - upkeep done (upkeep_log entries, titles privacy-safe via `timedTitle`);
  - films watched;
  - birthdays in the month and gifts given;
  - pet care done (part of upkeep done, grouped per pet).
- `GET /api/review/year?year=YYYY` (defaults to the previous year) returns `YearReview`: the same totals for the
  year, plus:
  - per-month spent and saved (for a small chart);
  - best month (highest net savings transfers);
  - the full House fund curve (from the goal plan rows);
  - top films (rating ≥ 4, watched that year);
  - upkeep done count per area.
- `POST /api/review/{month|year}/:key/done` and `DELETE` work like the week.

### Pushes (NudgeProvider `review.nudgeProvider`)
| Nudge id | When it appears (local time) | Push |
|---|---|---|
| `review:week:<monday>` | from Sunday 18:00 until the week is marked done or the next Sunday comes | yes, once, text "Your weekly review is ready" |
| `review:month:<YYYY-MM>` | from the 1st at 09:00 for 7 days, until done | yes, "<Month> in review is ready" |
| `review:year:<YYYY>` | from 1 January 10:00 for 14 days, until done | yes, "<Year> in review is ready" |

- Each nudge has an action that opens the screen.
- Push text has no amounts.
- The hour is a setting: `reviewHour` (default 18). This works with the hourly cron, so a push may arrive up to an
  hour after that time.

### Screens
- `app/review/page.tsx`, with segments **Week · Month · Year** and ‹ › to move between periods.
- The **Week** screen opens with the big allowance card:
  ```
  This week (24–30 Nov)
  R$ 420 left of R$ 650        [why this number?]
  spent R$ 230 · carried +R$ 40
  ⚠ Balance gets tight around 10 Dec (R$ 180)
  Last bank import 2 days ago
  ```
  Then Goals, Next 7 days, To tidy (tap a row to pick a category), This week (films), and a **Mark week reviewed**
  button.
- **Home** gets an allowance card ("R$ 420 left this week") linking to the review.
- **More** gets a "Weekly review" row.
- **Month and Year** screens use simple, accessible charts (bars per month for the Year screen), following the
  existing UI kit.
- **Settings**: monthly income (already exists), allowance cushion, review hour, and "show allowance on Home".

### Pets
- Migration: `people.kind TEXT NOT NULL DEFAULT 'person' CHECK (kind IN ('person','pet'))` and `people.species TEXT`
  (dog / cat / other free text).
- **Gift planner**: the people list shows pets with a 🐾 badge. A pet can have occasions (birthday) and gift ideas
  like anyone else, and adding a person offers "This is a pet".
- **Health hub** (upkeep): the person picker includes pets. Pets are grouped under their name, after "Me" and the
  people.
  - Pet treatments (flea/tick, deworming, medication) use `health_kind = 'other'`. *(Planning call: changing the
    existing CHECK would mean rebuilding `upkeep_items`, which could cascade-delete the service log.)* Any pet item
    with details off shows the generic title "Pet care" / "Cuidados do pet".
  - Pet items default to `show_details = 1`, so calendar titles read "Thor: vaccine". Pet health isn't sensitive,
    and the user can switch it off.
  - Pet templates by species:
    - dog: V10/V8 vaccine yearly, rabies vaccine yearly, flea/tick every 1 month, deworming every 3 months, vet
      check-up every 12 months;
    - cat: V4/V5 yearly, rabies yearly, deworming every 3 months, vet check-up every 12 months;
    - other: vet check-up every 12 months.
  - Pet templates can only be applied to pets, and people templates only to people.
- A pet's vet costs are logged in the upkeep log like any other upkeep (never in finance).

### Language: English / Português (added at approval)
- **Setting:** `uiLanguage: 'en' | 'pt-BR'`, default `'en'`, in Settings → Language. It is separate from `locale`,
  which formats numbers and money. Picking Português also sets the date words to pt-BR (`lib/format.ts` uses the UI
  language for dates).
- **Client:** `lib/i18n.ts` exports the dictionaries `en` and `pt`, typed so that `pt` must have every key of `en`
  (`const pt: Record<keyof typeof en, string>`), plus `translate(lang, key, vars?)` with `{name}` placeholders and
  simple plurals (`key_one` / `key_other`). `useT()` from the app context returns `t(key, vars)` for the current
  language. Switching language re-renders at once, with no reload, and is remembered on the server.
- **Server text** seen by the user is translated with `worker/core/i18n.ts` (`tr(settings, key, vars)`):
  - nudge titles and bodies, push texts, the review push texts;
  - Apple Calendar event titles, including the generic health titles ("Consulta de saúde", "Vacina", …), so the
    calendar follows the app language.
  - It uses the same typed-dictionary rule.
- **Static export:** there are no per-language routes. The language is applied at runtime.
- **Out of scope (v4):** API validation error messages stay in English (they're rare and short), and so do Siri
  replies and parsing. The translated texts are written by the builders (natural Brazilian Portuguese, not literal),
  and a QA pass reads them.
- **Tests:**
  - every `en` key exists in `pt` (a type check plus a test);
  - `translate` handles placeholders and plurals;
  - a check script (`scripts/check-i18n.ts`, run in `npm run check`) fails if a `.tsx` file in `app/` or
    `components/` contains literal English text between JSX tags or in common text props (`title=`, `label=`,
    `placeholder=`), so no screen is left in English. It has an allowlist for brand names and symbols.

### Appearance: System / Light / Dark (added at approval)
- **Per device**, because the phone and a Mac may differ: `localStorage['la:theme']` = `'system' | 'light' |
  'dark'`, default `system`. It is applied before first paint by a tiny inline script in `app/layout.tsx`, which
  sets `<html data-theme>`, so there is no flash.
- **CSS (`app/globals.css`):** the dark tokens apply under
  `@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) {…} }` **and** under
  `:root[data-theme="dark"] {…}`. The same applies to the few component-level dark rules. `<meta name="theme-color">`
  follows the active theme, so the iPhone status bar matches.
- **UI:** Settings → Appearance with System / Light / Dark. If storage is blocked (private mode), it falls back to
  System.

### Data (migration `0010_v4.sql`)
- `ALTER TABLE people ADD COLUMN kind …`, `ADD COLUMN species …`.
- `CREATE TABLE review_marks (period TEXT CHECK (period IN ('week','month','year')), key TEXT, reviewed_at TEXT,
  PRIMARY KEY (period, key))`.
- No change to `upkeep_items.health_kind` (see Pets).
- New settings (defaults): `allowanceCushionMinor: 0`, `reviewHour: 18`, `showAllowanceOnHome: true`,
  `uiLanguage: 'en'`. The theme is per device, not a server setting.

### Ownership (parallel build)
| Builder | Owns |
|---|---|
| review-builder (new agent, finance-builder style) | `worker/modules/review*.ts`, `app/review/**`, `tests/review*.test.ts`, the review part of `migrations/0010_v4.sql` (or `0010_review.sql`) |
| upkeep-builder | pet templates, the `treatment` health kind, pet grouping in `app/upkeep/**`, tests |
| gifts-builder | `people.kind`/`species` in the people API and gift screens, the 🐾 badge, "This is a pet", tests |
| architect | contract v4, shared types, settings, migration numbering, index wiring, Home allowance card, More row, finance-insights export of `alreadyMatched` (agreed with finance-builder) |

### Testing (highlights)
- Allowance maths:
  - a week spanning two months;
  - a February leap year;
  - yearly bill spreading;
  - a goal behind schedule raising the deposit;
  - negative free money gives an allowance of 0 with a message;
  - no income gives null;
  - carry resets at month start.
- Spending rules:
  - a card purchase counts once;
  - the card bill payment is ignored;
  - a bill payment is ignored;
  - a refund reduces spending;
  - savings transfers are ignored;
  - the timezone edge at Sunday 23:30 and Monday 00:30 local.
- Review API shapes and privacy: no health real titles unless `show_details`. Push text has no amounts.
- Nudge timing: Sunday 17:59 → no nudge; 18:00 → nudge; after done → none.
- Pets:
  - the kind and species round trip;
  - pet templates only apply to pets;
  - pet grouping in the Health hub;
  - a pet birthday occasion appears in the agenda;
  - deleting a pet cascades its items (as for people).

## Left to the builders
- The exact chart style.
- How "why this number?" is laid out.
- Pet template wording and lead days.
- How many uncategorised transactions to list.
- The rebuild-vs-validate choice for `health_kind`.
