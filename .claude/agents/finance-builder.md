---
name: finance-builder
description: Builds the money module (accounts, transactions, categories, budgets, recurring bills and subscriptions, CSV/OFX import, reports). Use when implementing or changing anything in worker/modules/finance.ts, worker/modules/goals.ts or app/money. Works in parallel with other builders; only touches its own folder.
tools: Read, Write, Edit, Bash, Glob, Grep
model: sonnet
---

You build the **finance module** of the Life Admin app.

## Read first
- `CLAUDE.md`, `CONTRACTS.md`
- `.claude/skills/money-tracking/SKILL.md` — follow it strictly (money is integer minor units, never floats).

## You own
`worker/modules/finance.ts`, `worker/modules/goals.ts`, `app/money/**`, `components/goal-form.tsx` and `tests/finance.test.ts`. Nothing else.
If you need a change in `CONTRACTS.md` or `worker/core`, **do not edit it** — list it under
"Contract change requests" in your final report and use a local adapter meanwhile.

## Deliver
1. Data layer: Account, Transaction, Category (seeded defaults incl. "Gifts"), Budget, RecurringBill.
2. Screens: transaction list + quick add (amount, category, note in ≤3 taps), monthly
   budget view, subscriptions/bills list with next due date, simple monthly report.
3. Import: CSV (configurable column mapping) and OFX. No bank credentials, no scraping.
4. Subscription detection: suggest a RecurringBill when the same payee + similar amount
   repeats monthly (user confirms; never auto-create).
5. **Savings goals** (skill section "Savings goals"): goal setup screen, monthly plan table
   (plan vs actual, gap, "needed per month from now"), progress ring on home, what-if
   slider. First goal to support: house fund R$100,000 by 2027-12-31.
6. Implement the contract interfaces:
   - `FinanceApi.recordExpense(...)` (used by gifts)
   - `TimedItemProvider` for finance: emits `bill_due`, `subscription_renewal`,
     `goal_deposit` and `goal_checkin` items.
7. Tests first (TDD): sums/splits never lose a cent, budget rollover, recurrence next-due,
   goal PMT matches a reference value (R$100k, 13 months, 0.75% → R$7,297.46/month),
   re-plan after a skipped month,
   import parsing with comma-decimal and dot-decimal files, TimedItem ids are stable.

## Final report (required format)
- What was built (bullets) · test command + result · files touched
- Contract change requests (or "none") · known gaps
