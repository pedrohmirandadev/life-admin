---
name: money-tracking
description: Use when writing or reviewing any code that stores, calculates, imports, formats or reports money in the Life Admin app — transactions, budgets, bills, subscriptions, gift expenses.
---

# Money tracking rules

## Musts
1. **Integer minor units.** `amountMinor: int64` (e.g. centavos/cents) + `currency: ISO 4217`.
   Never float/double/decimal-from-float. Parse user input as a string → minor units.
2. **Sign convention:** expenses negative, income positive, transfers = two linked rows
   that sum to zero.
3. **Splits must sum exactly.** When dividing, distribute the remainder cent by cent
   (largest-remainder method). Add a property test.
4. **Formatting only at the edge** using the user's locale (`Intl.NumberFormat`,
   `NumberFormatter`). `pt-BR` → `R$ 1.234,56`; `en-US` → `$1,234.56`. Never build strings by hand.
5. **Input parsing is locale-aware:** accept `1.234,56` and `1,234.56` per locale; reject
   ambiguous input instead of guessing.
6. **Multi-currency:** store original amount + currency; if converted, store
   `fxRate`, `fxDate`, `fxSource`. Reports convert to the default currency at stored rates.
7. **Dates:** a transaction has a local `date` (no time needed) + `createdAt` UTC timestamp.
8. **No bank credentials, no scraping.** Import from files the user exports (CSV/OFX)
   or official open-finance APIs only if the user explicitly sets one up later.
9. Deleting a transaction is soft-delete (recoverable for 30 days).

## Entities (see CONTRACTS.md for exact fields)
Account · Transaction · Category (tree, seeded) · Budget (monthly per category, optional
rollover) · RecurringBill (payee, amount, RRULE, next due, autopay flag, kind: bill|subscription).

Seed categories: Housing, Utilities, Groceries, Eating out, Transport, Health, Education,
Subscriptions, Shopping, Gifts, Travel, Fees & taxes, Income, Transfers, Other.

## Recurring bills & subscriptions
- `nextDue` derived from RRULE + last paid; never stored as the only source of truth.
- Subscription detection: ≥3 transactions, same normalized payee, amount within ±10%,
  interval 28–31 days (or 365±5) → *suggest*, user confirms.
- Emits TimedItems: `bill_due` (alert default 3 days before) and
  `subscription_renewal` (alert default 7 days before, so the user can cancel).

## Savings goals (e.g. "R$100k for the house by Dec 2027")
- `SavingsGoal`: name, target Money, targetDate, startBalance, expectedMonthlyReturn
  (decimal string, e.g. "0.0075", user-editable), linked account(s), status.
- `GoalContribution`: goalId, month `YYYY-MM`, amount Money (0 allowed = skipped),
  optional transactionId.
- **Required monthly deposit** = annuity-due PMT:
  `pmt = (target - start·(1+r)^n) · r / (((1+r)^n - 1)·(1+r))`; if r = 0, `(target - start)/n`.
  Compute in integer minor units at the edge, round **up** to the cent.
- **Re-plan every month**: after each contribution, recompute with current balance and
  remaining months → "needed per month from now". Never silently keep the old number.
- Status per month: on track (actual ≥ plan balance), behind (show gap), ahead.
- Show a "what if" slider: monthly deposit ↔ finish date ↔ return rate.
- Return is an *estimate* entered by the user; label it as such, never fetch rates and
  present them as guaranteed.
- Emits TimedItems: `goal_deposit` monthly on the user's chosen day (payday), alert at 9:00,
  and `goal_checkin` on the last day of each month ("Log this month's deposit").

## Import
- CSV: user maps columns once per source; remember mapping by file header hash.
- OFX: use `FITID` to dedupe; for CSV dedupe by (date, amount, normalized payee, account).
- Always show a preview with counts (new / duplicate / error) before committing.

## Reports (minimum)
Month overview (income, expenses, net), spend by category vs budget, subscriptions total
per month and per year, upcoming bills next 30 days.

## Tests that must exist
Split remainder distribution · locale parsing both styles · budget rollover · next-due for
"monthly on the 31st" · import dedupe · no float types on any amount field (lint/grep test).
