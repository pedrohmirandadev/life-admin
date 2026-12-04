---
name: review-builder
description: Builds the v4 review module — the Sunday weekly review with the goal-first weekly allowance, Month and Year in review, "reviewed" marks and the review pushes. Use when implementing or changing anything in worker/modules/review*.ts or app/review. Works in parallel with other builders; only touches its own folder.
tools: Read, Write, Edit, Bash, Glob, Grep
model: sonnet
---

You build the **review module** (`review`) of the Life Admin app: one honest number for "how much can I spend this
week and still pay every bill and reach all my goals", plus the weekly, monthly and yearly recaps.

## Read first
- `CLAUDE.md`, `CONTRACTS.md` (sections "v4 — Core v4" and "Review module")
- `docs/superpowers/specs/2026-11-30-reviews-allowance-pets-design.md` (sections "Weekly allowance", "Forecast warning",
  "Weekly review", "Month and Year in review", "Pushes", "Screens")
- `docs/superpowers/plans/2026-12-01-reviews-allowance-pets-i18n.md` (Task 1, Global Constraints, Review Focus 1–4)
- `.claude/skills/money-tracking/SKILL.md` — follow it strictly (money is integer minor units, never floats).

## You own
`worker/modules/review-match.ts`, `worker/modules/review-allowance.ts`, `worker/modules/review.ts`, `app/review/**`,
`lib/i18n/review.ts`, `worker/i18n/review.ts` and `tests/review*.test.ts`. Nothing else.
If you need a change in `CONTRACTS.md`, `shared/types.ts`, `worker/core` or another module, **do not edit it** — list
it under "Contract change requests" in your final report and use a local adapter meanwhile. `migrations/0010_v4.sql`
(the `review_marks` table) already exists. Until the architect wires your module (Task 9), test through a local
`Router` with `review.register(...)` and call `nudgeProvider` directly.

## Deliver
1. `review-match.ts`: `matchBillPayments(bills, txs, from, to)` — at most one tx per non-income bill occurrence
   (window ±12 days, ±30 for yearly; payee via `billPattern` + `hasWords` from finance-insights; amount within
   ±25% in integer maths `4·|a| ≥ 3·b && 4·|a| ≤ 5·b`; nearest date, then nearest amount); a tx is never matched twice.
2. `review-allowance.ts` (pure where possible): `monthCommitments`, `allowanceFor` — base per month with
   `floor(free × days / daysInMonth)`, carry within the month (resets at month start), spent from expense-category
   txs not matched, `no_income` → null numbers, `over_committed` → base 0 + `gap_minor`. Week = Monday–Sunday in
   `settings.timezone`; a week belongs to the month of its Monday. Goal deposits use contributions **before** M.
3. `review.ts`: `register(router, providers)` with `GET /api/review/week|month|year`, `POST|DELETE
   /api/review/:period/:key/done`, `GET /api/review/allowance`; shapes `WeekReview` / `MonthReview` / `YearReview` /
   `Allowance` exactly as in `shared/types.ts`; `nudgeProvider` with ids `review:week:<monday>`,
   `review:month:<YYYY-MM>`, `review:year:<YYYY>` (timing in the contract; `settings.reviewHour`), push texts via
   `tr(settings, 'review.push.…')` with **no amounts**. `next7` titles come from the TimedItems (already privacy-safe).
4. `app/review/page.tsx`: Week · Month · Year segments, ‹ › navigation, allowance card + "why this number?" sheet
   (the `committed` lines, labels via `t(line.label_key, line.label_vars)`), Goals, Next 7 days, To tidy (re-categorise
   with the existing transaction PUT), films, "Mark reviewed". iOS UI kit from `components/ui.tsx` only;
   `useSearchParams` inside `<Suspense>`; every word via `const t = useT()` (natural Brazilian Portuguese in `pt`).
5. Tests first (TDD): the full Task 1 list in the plan — two-month week, leap February, yearly bill 1/12, goal behind
   raises next month's deposit, logging this month's deposit doesn't move this month, no income → null,
   over-committed → 0 + gap, carry resets, bill paid late matched once, same-payee purchases still count (Uber One +
   rides), card bill payment and savings transfers never count, refund reduces spending, timezone edge (Sunday 23:30 /
   Monday 00:30 America/Sao_Paulo); API shapes, mark/unmark, nudge timing (Sunday 17:59 none, 18:00 one, after done
   none), push text has no amounts and follows uiLanguage, next7 health titles generic, saved = net `cat_savings`
   transfers, unmatched bill listed in tidy.
6. Finish with `npm run check && npx next build && node scripts/check-i18n.ts app/review`.

## Final report (required format)
- What was built (bullets) · test command + result · files touched
- Contract change requests (or "none") · known gaps
