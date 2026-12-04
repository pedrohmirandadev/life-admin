# v4 — Weekly review + allowance, Month/Year in review, Pets, Português, Light/Dark — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> Project workflow on top: Phase 0 (architect) → builders in worktrees (batch A: Tasks 1–4, then batch B: Tasks 5–8) → `qa-guardian` per branch → merge → Task 9 integrate + end-to-end QA → PR.

**Goal:** Ship the Sunday weekly review with a goal-first weekly allowance, monthly and yearly recaps, pets in the Health hub, a Português UI option and a System/Light/Dark appearance choice.

**Architecture:**
- A new `review` module computes week, month and year summaries on demand from existing data. Pure allowance maths lives in `review-allowance.ts`, and single-payment bill matching in `review-match.ts`. Only "reviewed" marks are stored. Pushes go through a NudgeProvider.
- Pets are `people.kind = 'pet'`.
- i18n uses per-module typed dictionaries (client `lib/i18n/<module>.ts`, server `worker/i18n/<module>.ts`), merged by an architect-owned index, so builders never edit the same file.
- The theme is per device, applied before first paint.

**Tech Stack:** TypeScript, Cloudflare Worker (zero runtime deps), D1, Next.js static export, `node --test`.

**Spec:** `docs/superpowers/specs/2026-11-30-reviews-allowance-pets-design.md`

## Global Constraints
- Money = integer minor units + ISO currency; never floats (the allowance uses integer floor division per month).
- Timezone from `settings.timezone`. Number format from `settings.locale`. UI words from `settings.uiLanguage` (`'en' | 'pt-BR'`, default `'en'`).
- Zero runtime deps in `worker/`. `.ts` imports in worker/lib/tests/scripts. Erasable TS only. No `dangerouslySetInnerHTML`. `useSearchParams` inside `<Suspense>`.
- Week = Monday–Sunday local, and a week belongs to the month of its Monday. Carry resets each month.
- Review push texts contain no amounts. Health real titles stay generic unless `show_details = 1`. Pet items default to `show_details = 1` and use the generic title "Pet care" / "Cuidados do pet" when it is off.
- Migration: `0010_v4.sql` (architect). **No change to the `upkeep_items.health_kind` CHECK**: pet treatments use `health_kind = 'other'`, because rebuilding the table could cascade-delete `upkeep_log` rows.
- Every translated screen: no literal English text left in JSX or in `title=` / `label=` / `placeholder=` props (`node scripts/check-i18n.ts <paths>` passes). Portuguese is natural Brazilian Portuguese, not literal.
- `npm run check` and `npx next build` pass at the end of every task.

## Review Focus
1. **A salary or bill paid on a different day than planned** (e.g. rent paid on the 3rd instead of the 1st): it is still matched once (±12 days), so it isn't counted as spending. *(Task 1: `bill paid late is matched once`.)*
2. **Many purchases from a subscription's payee** (Uber One + 6 rides): only the subscription charge is excluded, and the rides count. *(Task 1: `same-payee purchases still count`.)*
3. **A week with no income configured, or with income below the commitments**: the allowance is null with a "set your income" hint, or 0 with a "plan doesn't fit" gap. It never shows a negative allowance. *(Task 1: `no income → null`, `over-committed → 0 + gap`.)*
4. **Switching language mid-session**: every visible screen, the next push and the next calendar refresh use the new language, and nothing needs a reload. *(Task 0: `translate falls back to en for a missing pt key at runtime` + Task 9: `nudge titles follow uiLanguage`.)*
5. **Theme in private mode or with storage blocked**: the page still renders, following the system theme, with no error. *(Task 0: `theme script tolerates storage errors`.)*

---

### Task 0: Contract v4, settings, migration, i18n + theme infrastructure (architect; blocks all others)

**Files:**
- Modify: `CONTRACTS.md` (append "# v4 — Status: frozen v4"), `CLAUDE.md` (Decisions v4 + Status), `.claude/skills/parallel-build/SKILL.md` (ownership rows), `shared/types.ts`, `worker/core/db.ts` (DEFAULT_SETTINGS), `worker/index.ts` (settings validation), `app/globals.css`, `app/layout.tsx`, `app/settings/page.tsx`, `lib/format.ts` (date words follow the UI language), `worker/modules/finance-insights.ts` (add `export` to `billPattern` and `hasWords` only, with a note in the contract), `package.json` (no change to `check` yet)
- Create: `migrations/0010_v4.sql`, `lib/i18n/index.ts`, `lib/i18n/common.ts`, empty module stubs `lib/i18n/{review,upkeep,gifts,money,vault,watchlist,reminders,calendar,shell}.ts`, `worker/core/i18n.ts`, server stubs `worker/i18n/{review,upkeep,gifts,finance,vault,reminders,calendar,common}.ts`, `scripts/check-i18n.ts`, `.claude/agents/review-builder.md` (copy of finance-builder with the Task 1 brief)
- Test: `tests/core.test.ts`, `tests/i18n.test.ts`, `tests/api.test.ts`

**Interfaces — Produces:**
```ts
// shared/types.ts
export type UiLanguage = 'en' | 'pt-BR';
// Settings += uiLanguage: UiLanguage; allowanceCushionMinor: Minor; reviewHour: number; showAllowanceOnHome: boolean;
// Person += kind: 'person' | 'pet'; species: string | null;
// NudgeKind += 'review_week' | 'review_month' | 'review_year';
export interface AllowanceLine { label_key: string; label_vars?: Record<string, string>; amount_minor: Minor }
export interface Allowance { week_start: ISODate; week_end: ISODate; month: MonthKey; income_minor: Minor | null; committed: AllowanceLine[]; free_month_minor: Minor | null; base_minor: Minor | null; carry_minor: Minor; available_minor: Minor | null; spent_minor: Minor; left_minor: Minor | null; status: 'ok' | 'no_income' | 'over_committed'; gap_minor: Minor }
export interface ForecastWarning { tight_date: ISODate | null; tight_balance_minor: Minor | null; import_age_days: number | null; stale_accounts: string[] }
export interface WeekReview { start: ISODate; end: ISODate; result: Allowance; next: Allowance; by_category: { category: string; spent_minor: Minor }[]; budgets: BudgetStatus[]; warning: ForecastWarning; goals: { id: string; name: string; progress: number; status: GoalPlan['status']; deposit_this_month_minor: Minor }[]; next7: (AgendaItem & { no_gift_idea?: boolean })[]; tidy: { uncategorised: Transaction[]; uncategorised_count: number; unmatched_bills: { id: string; payee: string; due: ISODate }[] }; watched: { id: string; title: string }[]; reviewed_at: string | null }
export interface MonthReview { month: MonthKey; spent_minor: Minor; income_minor: Minor; saved_minor: Minor; top_categories: { category: string; spent_minor: Minor }[]; weeks_within: number; weeks_total: number; budgets_over: string[]; goals: { id: string; name: string; progress: number; status: GoalPlan['status'] }[]; upkeep_done: { title: string; area: UpkeepArea; owner: string | null; done_on: ISODate }[]; watched: { id: string; title: string; rating: number | null }[]; birthdays: { person: string; date: ISODate; gift_given: boolean }[]; reviewed_at: string | null }
export interface YearReview { year: string; spent_minor: Minor; income_minor: Minor; saved_minor: Minor; months: { month: MonthKey; spent_minor: Minor; saved_minor: Minor }[]; best_month: MonthKey | null; house_fund: GoalPlanRow[] | null; top_films: { id: string; title: string; rating: number }[]; upkeep_by_area: Record<UpkeepArea, number>; top_categories: { category: string; spent_minor: Minor }[]; reviewed_at: string | null }
```
- `lib/i18n/index.ts`: `export type Dict = Record<string, string>`. Each module file exports `export const en = {...} as const; export const pt: Record<keyof typeof en, string> = {...}`. The index merges all modules into `EN` and `PT` and exports `translate(lang: UiLanguage, key: string, vars?: Record<string, string | number>): string` (`{name}` placeholders; when `vars.count` is given it tries `key_one` / `key_other` first; a missing pt key falls back to en, and a missing key returns the key).
- `components/app-context.tsx`: `useT(): (key: string, vars?: Record<string, string | number>) => string` reads `settings.uiLanguage`.
- `worker/core/i18n.ts`: `tr(settings: Pick<Settings, 'uiLanguage'>, key: string, vars?): string`, with the same rules, merging `worker/i18n/*.ts`.
- `scripts/check-i18n.ts <paths...>`: exits 1 and lists `file:line` for JSX text nodes matching `/[A-Za-z]{2,}/` that aren't inside `{t(...)}`, and for `title|label|placeholder|aria-label="..."` literals with letters. Allowlist file `scripts/i18n-allow.txt` (brand names: TMDB, JustWatch, Nubank, OFX, Face ID, Siri, iCloud, PIX, FGTS, CDI, IPVA, R$).
- Migration `0010_v4.sql`: `ALTER TABLE people ADD COLUMN kind TEXT NOT NULL DEFAULT 'person' CHECK (kind IN ('person','pet'))`; `ALTER TABLE people ADD COLUMN species TEXT`; `CREATE TABLE review_marks (period TEXT NOT NULL CHECK (period IN ('week','month','year')), key TEXT NOT NULL, reviewed_at TEXT NOT NULL, PRIMARY KEY (period, key))`.
- Settings validation (PUT `/api/settings`): `uiLanguage` ∈ {en, pt-BR}; `allowanceCushionMinor` an integer ≥ 0; `reviewHour` an integer 0–23; `showAllowanceOnHome` a boolean. Defaults: `'en'`, 0, 18, true.
- Theme:
  - `app/layout.tsx` inline script (before paint): `try { var t = localStorage.getItem('la:theme'); if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t } catch (e) {}`.
  - CSS: dark tokens apply under `@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) {...} }` and under `:root[data-theme="dark"] {...}`, and so does the `.seg` dark rule.
  - `<meta name="theme-color">` is updated when the theme changes.
  - `lib/theme.ts`: `getTheme(): 'system' | 'light' | 'dark'`, `setTheme(t)` (try/catch).
- Settings page: **Appearance** (System / Light / Dark) and **Language** (English / Português) rows, translated through `lib/i18n/shell.ts`.

- [ ] **Step 1: Write failing tests**:
  - `tests/i18n.test.ts`:
    - `every en key has a pt key` (iterate the module files);
    - `placeholders and plurals` (`translate('pt-BR','x.count',{count:1})` uses `_one`);
    - `translate falls back to en for a missing pt key at runtime`;
    - `tr uses settings.uiLanguage`;
    - `check-i18n flags literal JSX text and passes t() calls` (fixture strings).
  - `tests/core.test.ts`: `theme script tolerates storage errors` (evaluate the inline script string with a throwing `localStorage` → no throw, no `data-theme`).
  - `tests/api.test.ts`:
    - `settings v4 validation` (uiLanguage 'fr' → 400; reviewHour 24 → 400; cushion -1 → 400; valid values saved);
    - `people kind and species round-trip after migration` (insert via SQL → read).
- [ ] **Step 2: Run** `npm test` → the new tests FAIL.
- [ ] **Step 3: Implement** everything above, plus CONTRACTS.md v4 (copy every task's Interfaces block), the ownership rows (`review-builder` → `worker/modules/review*.ts`, `app/review/**`, `lib/i18n/review.ts`, `worker/i18n/review.ts`, `tests/review*.test.ts`; each existing builder also owns its `lib/i18n/<module>.ts` and `worker/i18n/<module>.ts`), and the `review-builder` agent file.
- [ ] **Step 4: Run** `npm run check && npx next build` → PASS.
- [ ] **Step 5: Commit** `contract: v4 frozen — reviews, allowance, pets, i18n + theme infrastructure`.

---

### Task 1: Review module (review-builder) — batch A

**Files:** Create `worker/modules/review-match.ts`, `worker/modules/review-allowance.ts`, `worker/modules/review.ts`, `app/review/page.tsx`. Fill `lib/i18n/review.ts`, `worker/i18n/review.ts`. Test: `tests/review-allowance.test.ts`, `tests/review-api.test.ts`.

**Interfaces — Consumes:** `billPattern`, `hasWords` (finance-insights), `normalizePayee`, `listBills`, `budgetStatuses`, `buildForecast`, `computePlan`, `storedCdi` (goals), `collectItems` / `expandItems` (core), `tr`, `useT`. **Produces:**
- `matchBillPayments(bills: Bill[], txs: { id: string; date: ISODate; amount_minor: Minor; payee: string | null }[], from: ISODate, to: ISODate): { matched: Set<string>; unmatched: { id: string; payee: string; due: ISODate }[] }`. For each non-income bill occurrence due in [from−12, to] (±30 days for yearly), pick at most one tx: the payee matches the pattern, the date is within the window, `|amount| ∈ [0.75, 1.25] × bill.amount` (integer maths: `4·|a| ≥ 3·b && 4·|a| ≤ 5·b`), nearest date first, then nearest amount. A tx is never matched twice.
- `monthCommitments(env, settings, month): Promise<{ income_minor: Minor | null; lines: AllowanceLine[]; committed_minor: Minor }>`:
  - monthly bills and subscriptions;
  - yearly bills as `floor(amount/12)`;
  - yearly income as `floor(amount/12)`;
  - per active goal, `computePlan(goal, contributions with month < M, M, cdi).needed_per_month_from_now_minor`.
- `allowanceFor(env, settings, weekStart: ISODate): Promise<Allowance>`:
  - base = Σ over the week's months of `floor(free(M) × daysOfWeekIn(M) / daysInMonth(M))`;
  - carry from the earlier weeks of the same month;
  - spent = −Σ amounts of expense-category txs in the week, not matched;
  - status `no_income` when income is null (base, available and left are null);
  - status `over_committed` when free < 0 (base 0, `gap_minor` = −free).
- `register(router: Router, providers: TimedItemProvider[])`:
  - `GET /api/review/week?start=`, `/month?month=`, `/year?year=` (shapes from Task 0);
  - `POST|DELETE /api/review/:period/:key/done`;
  - `GET /api/review/allowance` → `{ allowance: Allowance }` for the current week (used by the Home card).
- `nudgeProvider`: ids `review:week:<monday>` (Sunday ≥ `reviewHour` local, until marked or the week after ends), `review:month:<YYYY-MM>` (1st ≥ 09:00, for 7 days), `review:year:<YYYY>` (1 Jan ≥ 10:00, for 14 days). Push true. Titles come from `tr(settings, 'review.push.week' | …)` with no amounts.
- `app/review/page.tsx`: Week · Month · Year segments, ‹ › period navigation, the allowance card with a "why this number?" sheet listing `committed` lines, tidy rows that re-categorise via the existing transaction PUT, and a "Mark reviewed" button.

- [ ] **Step 1: Write failing tests**:
  - `tests/review-allowance.test.ts` (pure, with fixtures):
    - `week spanning two months` (Mon 29 Dec–Sun 4 Jan: 3 days of Dec free + 4 days of Jan free, floor per month);
    - `leap February` (daysInMonth 29);
    - `yearly bill spread 1/12`;
    - `goal behind raises next month's deposit` (contributions short in M−1 → needed in M > plan deposit);
    - `logging this month's deposit does not change this month's allowance`;
    - `no income → null`;
    - `over-committed → 0 + gap`;
    - `carry resets at month start`;
    - `bill paid late is matched once`;
    - `same-payee purchases still count` (Uber One R$9.90 subscription + 6 rides in the same week → the subscription charge is matched, all 6 rides count);
    - `card bill payment and savings transfers never count`;
    - `refund reduces spending`;
    - `timezone edge` (tx at Sunday 23:30 and Monday 00:30 local, America/Sao_Paulo).
  - `tests/review-api.test.ts`:
    - week, month and year shapes;
    - mark/unmark;
    - `nudge timing` (Sunday 17:59 → none; 18:00 → one; after done → none);
    - `push text has no amounts and follows uiLanguage`;
    - `next7 health titles stay generic`;
    - `saved = net cat_savings transfers, goal contributions not added`;
    - `unmatched bill listed in tidy`.
- [ ] **Step 2: Run** `node --test tests/review-*.test.ts` → FAIL.
- [ ] **Step 3: Implement** the files above. The screen uses `useT()` only; no literal text.
- [ ] **Step 4: Run** `npm run check && npx next build && node scripts/check-i18n.ts app/review` → PASS.
- [ ] **Step 5: Commit** `review: weekly allowance, week/month/year reviews, review pushes`.

---

### Task 2: Pets in the Health hub + translate upkeep (upkeep-builder) — batch A

**Files:** Modify `worker/modules/upkeep*.ts`, `app/upkeep/**`, `app/renewals/**`. Fill `lib/i18n/upkeep.ts`, `worker/i18n/upkeep.ts`. Test: `tests/upkeep*.test.ts`.

**Produces:**
- `timedTitle(item, owner: { name: string; kind: 'person' | 'pet' } | null, settings): string`:
  - a pet item with show_details off → `tr('upkeep.generic.pet')` ("Pet care" / "Cuidados do pet");
  - a health item → `tr('upkeep.generic.<health_kind|none>')`;
  - show_details on → `"<owner>: <title>"` for pets, `"<title> — <owner>"` for people.
  - Update every caller (provider, renewals, review via import).
- Pet templates in `TEMPLATES` (keys `pet.dog.v10`, `pet.dog.rabies`, `pet.dog.flea` (1 m), `pet.dog.deworm` (3 m), `pet.dog.checkup` (12 m), `pet.cat.v4`, `pet.cat.rabies`, `pet.cat.deworm`, `pet.cat.checkup`, `pet.other.checkup`), each with `area 'health'`, `health_kind` vaccine/other/checkup, and a new template field `for: 'person' | 'pet'`. Apply rejects a pet template for a person and the reverse (400). When the owner is a pet, the template list is filtered by `people.species` (dog / cat / other).
- A new item for a pet defaults to `show_details = 1`.
- Health hub grouping: "Me" first, then people, then pets (🐾 + name).

- [ ] **Step 1: Write failing tests:** `pet generic title` (en + pt); `pet item shows details by default`; `pet templates only for pets, filtered by species`; `deleting a pet cascades its items`; `health generic titles follow uiLanguage in the provider`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** the above, and move every visible string in `app/upkeep/**` and `app/renewals/**` to `t()` with natural pt-BR. Templates' titles become i18n keys.
- [ ] **Step 4: Run** `npm run check && npx next build && node scripts/check-i18n.ts app/upkeep app/renewals` → PASS.
- [ ] **Step 5: Commit** `upkeep: pets in the Health hub; Português`.

---

### Task 3: Pets in people + translate gifts (gifts-builder) — batch A

**Files:** Modify `worker/modules/gifts.ts`, `app/gifts/**`. Fill `lib/i18n/gifts.ts`, `worker/i18n/gifts.ts`. Test: `tests/gifts*.test.ts` (create `tests/gifts.test.ts` if missing).

**Produces:**
- `/api/people` POST/PUT accept `kind` ('person' | 'pet', default 'person') and `species` (≤ 30 chars, only when the kind is pet, else null). GET returns both.
- Occasion TimedItem titles go through `tr` ("Thor's birthday" / "Aniversário de Thor").
- Gift screens: a 🐾 badge for pets, and a "This is a pet" toggle with a species choice (Dog / Cat / Other).

- [ ] **Step 1: Write failing tests:** `pet kind and species round-trip`; `species ignored for people`; `invalid kind → 400`; `pet birthday appears in agenda with translated title`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** and translate `app/gifts/**`.
- [ ] **Step 4: Run** `npm run check && npx next build && node scripts/check-i18n.ts app/gifts` → PASS.
- [ ] **Step 5: Commit** `gifts: pets as people; Português`.

---

### Task 4: Translate money and house (finance-builder) — batch A

**Files:** `app/money/**`, `app/house/**`, `components/goal-form.tsx`, plus server strings in `worker/modules/finance*.ts`, `goals.ts`, `house.ts` (nudge titles/bodies, TimedItem titles such as bill names stay user text, "Card bill", goal deposit titles). Fill `lib/i18n/money.ts`, `worker/i18n/finance.ts`. Test: `tests/finance*.test.ts`, `tests/house.test.ts`.
- [ ] **Step 1: Write failing tests:** `finance nudge titles in pt-BR` (budget_over, low_balance, subscription_suggest); `goal deposit TimedItem title in pt-BR`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** with `tr` / `t()`.
- [ ] **Step 4: Run** `npm run check && npx next build && node scripts/check-i18n.ts app/money app/house components/goal-form.tsx` → PASS.
- [ ] **Step 5: Commit** `money/house: Português`.

### Task 5: Translate vault and security (vault-builder) — batch B
`app/vault/**`, `app/security/**`, `lib/passkey-client.ts` messages, vault TimedItem titles ("Passport expires" → "Passaporte vence"), `lib/i18n/vault.ts`, `worker/i18n/vault.ts`. Tests: `doc expiry title in pt-BR`, `check-i18n app/vault app/security`. Commit `vault/security: Português`.

### Task 6: Translate watchlist (watchlist-builder) — batch B
`app/watchlist/**`, `lib/i18n/watchlist.ts`. The TMDB/JustWatch attribution lines stay verbatim in English (they're required wording). Tests: `check-i18n app/watchlist`. Commit `watchlist: Português`.

### Task 7: Translate reminders and notifications (reminders-builder) — batch B
`app/reminders/**`, `app/notifications/**`, push payload texts in `worker/integrations/push.ts` (through `tr`), `lib/i18n/reminders.ts`, `worker/i18n/reminders.ts`. Tests: `push payload title follows uiLanguage`. Commit `reminders/push: Português`.

### Task 8: Translate calendar and shortcuts screens (calendar-sync-builder) — batch B
`app/calendar/**`, `app/shortcuts/**`, `lib/i18n/calendar.ts`, ICS calendar name / X-WR-CALNAME via `worker/i18n/calendar.ts`. Tests: `ICS calendar name in pt-BR`. Siri replies stay English (non-goal). Commit `calendar/shortcuts: Português`.

Each of Tasks 5–8 ends with `npm run check && npx next build && node scripts/check-i18n.ts <their paths>` passing.

---

### Task 9: Integrate (architect; after QA approves Tasks 1–8)

**Files:** `worker/index.ts`, `components/AppShell.tsx`, `components/*.tsx`, `app/page.tsx`, `app/more/**`, `app/settings/**`, `app/layout.tsx`, `lib/i18n/shell.ts`, `lib/i18n/common.ts`, `package.json`, `README.md`, `CLAUDE.md`. Test: `tests/api.test.ts`.
- Wiring:
  - `review.register(r, providers)`;
  - `nudgeProviders += review.nudgeProvider`;
  - `push.ts` deep link `review:*` → `/review?period=week|month|year&key=…`.
- Home: the allowance card from `GET /api/review/allowance` (when `showAllowanceOnHome`): "R$ 420 left this week" plus "of R$ 650", linking to `/review`. When the status is `no_income`, the card says to set the income.
- More: a "Weekly review" row (`/review`). Translate the shell, Home, More, Settings and shared components.
- `package.json` `check`: `tsc --noEmit && node scripts/check-i18n.ts app components && node --test …`.
- Settings: monthly income (existing), allowance cushion, review hour, show allowance on Home.
- [ ] **Step 1: Write failing tests:** `nudge titles follow uiLanguage` (switch to pt-BR → `/api/nudges` titles in Portuguese); `review push deep link`; `allowance endpoint behind the lock`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** `npm run check && npx next build` → PASS, with `check-i18n` over all of `app components`.
- [ ] **Step 5:** `qa-guardian` end-to-end:
  - allowance correctness on seeded data;
  - privacy (no amounts in push, generic health titles in ICS/push in both languages);
  - Portuguese walkthrough in the browser (Playwright at 390×844), with a native-speaker-quality read of the main screens;
  - theme switching with no flash and storage blocked;
  - migration 0010 on a DB with data.
- [ ] **Step 6: Commit** `integrate v4: reviews, allowance, pets, Português, appearance`, update `CLAUDE.md` Status, push, and open a PR into `main`.
