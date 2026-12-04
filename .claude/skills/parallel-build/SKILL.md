---
name: parallel-build
description: Use when building or extending the Life Admin app with several agents at once. Defines the phases (contract → parallel build → review → integrate), folder ownership, worktrees, the dispatch prompt template and the merge order.
---

# Parallel build playbook

Parallel agents only work when they never wait on each other and never edit the same
file. Three things make that true here: **a frozen contract**, **strict folder
ownership**, and **mocks for every cross-module call**.

## Ownership map

| Folder | Owner |
|---|---|
| `CONTRACTS.md`, `CLAUDE.md`, `shared/types.ts`, `worker/core/**`, `worker/index.ts`, `components/AppShell.tsx`, `components/ui.tsx`, `app/globals.css`, `app/page.tsx`, `app/layout.tsx`, `app/more/**`, `app/settings/**`, `migrations/0001-0002`, `wrangler.toml`, `package.json`, `public/_headers`, `components/app-context.tsx`, `lib/api.ts`, `README.md`, `scripts/dev.ts`, `scripts/api-server.ts`, `scripts/shims.ts`, v4: `migrations/0010_v4.sql`, `shared/i18n.ts`, `lib/i18n/index.ts`, `lib/i18n/common.ts`, `lib/i18n/shell.ts`, `worker/i18n/common.ts` (and `worker/core/i18n.ts`), `lib/theme.ts`, `lib/format.ts`, `scripts/check-i18n.ts`, `scripts/i18n-allow.txt`, `tests/i18n.test.ts` | architect |
| `worker/modules/finance.ts`, `worker/modules/finance-*.ts`, `app/money/**` (except `app/money/goal/**`), `migrations/0003_finance.sql` | finance-builder |
| `worker/modules/goals.ts`, `worker/modules/house.ts`, `worker/integrations/bcb.ts`, `app/house/**`, `app/money/goal/**` (to be moved), `components/goal-form.tsx`, `migrations/0004_house.sql` | house-builder (finance-builder agent with the house brief) |
| `worker/integrations/push.ts`, `app/notifications/**`, `public/sw.js`, `scripts/vapid-keys.ts`, `migrations/0005_push.sql` | reminders-builder (push) |
| `worker/integrations/shortcuts.ts`, `app/shortcuts/**`, `migrations/0006_shortcuts.sql` | shortcuts-builder (calendar-sync-builder agent with the Siri brief) |
| `worker/modules/vault.ts`, `lib/vault-crypto.ts`, `app/vault/**` | vault-builder |
| `worker/modules/reminders.ts`, `app/reminders/**` | reminders-builder |
| `worker/modules/gifts.ts`, `app/gifts/**` | gifts-builder |
| `worker/integrations/calendar.ts`, `app/calendar/**` | calendar-sync-builder |
| `worker/modules/upkeep*.ts`, `app/upkeep/**`, `app/renewals/**`, `migrations/0007_upkeep.sql`, `tests/upkeep*.test.ts` | upkeep-builder (v3) |
| `worker/modules/watchlist.ts`, `worker/integrations/tmdb.ts`, `app/watchlist/**`, `migrations/0008_watchlist.sql`, `tests/watchlist*.test.ts` | watchlist-builder (v3) |
| `worker/integrations/cbor.ts`, `worker/integrations/webauthn.ts`, `worker/integrations/passkeys.ts`, `lib/passkey-client.ts`, `lib/vault-crypto.ts`, `worker/modules/vault.ts`, `app/vault/**`, `app/security/**`, `migrations/0009_passkeys.sql`, `tests/passkeys*.test.ts`, `tests/vault-crypto*.test.ts`, `tests/fixtures/webauthn.ts` | vault-builder (passkeys brief, v3) |
| `worker/modules/review*.ts`, `app/review/**`, `lib/i18n/review.ts`, `worker/i18n/review.ts`, `tests/review*.test.ts` | review-builder (v4) |
| `worker/modules/listings*.ts`, `lib/chavesnamao-client.ts`, `app/house/listings/**`, `migrations/0011_listings.sql`, `lib/i18n/listings.ts`, `worker/i18n/listings.ts`, `tests/listings*.test.ts`, `tests/chavesnamao*.test.ts` | house-hunter (v5) · `shared/listings-config.ts` is architect-owned |
| v4 dictionaries — each builder owns its own pair and nothing else: upkeep `lib/i18n/upkeep.ts` + `worker/i18n/upkeep.ts`; gifts `lib/i18n/gifts.ts` + `worker/i18n/gifts.ts`; finance/house `lib/i18n/money.ts` + `worker/i18n/finance.ts`; vault/security `lib/i18n/vault.ts` + `worker/i18n/vault.ts`; watchlist `lib/i18n/watchlist.ts`; reminders/push `lib/i18n/reminders.ts` + `worker/i18n/reminders.ts`; calendar/shortcuts `lib/i18n/calendar.ts` + `worker/i18n/calendar.ts` | the module's builder (v4) |
| `tests/<module>.test.ts` | the module's builder · `tests/api.test.ts` shared, coordinated by architect |

A builder that needs something outside its folder writes a **contract change request**
in its final report and uses a local adapter until the architect applies it.

## Phases

### Phase 0 — Contract (architect, sequential)
1. Get stack + calendar mode + currency/locale decisions from the user; write them in
   `CLAUDE.md → Decisions`.
2. Turn `CONTRACTS.md` into real types for the stack. Freeze it (mark `Status: frozen v1`).
3. Scaffold `worker/core`, `shared/types.ts`, the app shell (`components/AppShell.tsx`), test runner, empty module folders.
4. Write mocks: `MockFinanceApi`, `MockTimedItemProvider` (returns 3 fixed items),
   `MockReminderEngine`.
5. Commit to `main`. **No builder starts before this commit exists.**

### Phase 1 — Build (5 builders, parallel)
- One git worktree + branch per builder:
  `git worktree add ../la-<module> -b feat/<module>` (or the Agent tool's worktree isolation).
- Dispatch all five **in one message** so they run simultaneously.
- Each builder: read skill → write failing tests → implement → tests green → final report.

### Phase 2 — Review & merge (sequential)
1. Architect applies contract change requests (bump to `frozen v2`), notifies affected builders.
2. `qa-guardian` reviews each branch → APPROVE / CHANGES REQUIRED.
3. Send CHANGES REQUIRED back to the same builder (continue it, don't start fresh).
4. Merge approved branches in order: **finance → vault → gifts → reminders → calendar-sync**
   (providers before the aggregator, aggregator before the sync).

### Phase 3 — Integrate
1. Architect swaps mocks for real implementations in `worker/index.ts` wiring.
2. Full test suite green.
3. `qa-guardian` end-to-end run. Fix → re-run until all steps pass.

## Dispatch prompt template

```
You are <agent-name>. Repository: <path or worktree>. Branch: feat/<module>.
Contract version: CONTRACTS.md frozen v<N> (do not edit it).
Decisions: <paste CLAUDE.md Decisions block>.
Task: deliver everything in your agent definition's "Deliver" list.
Constraints: only touch your owned folders; use worker/core/mocks for other modules;
tests first; finish with the required final-report format.
```

## Adding a new module later
Add a row to the ownership map, add its entities/interfaces to `CONTRACTS.md`
(architect), create `.claude/agents/<module>-builder.md` by copying an existing builder,
and if it has dates, make it implement `TimedItemProvider` — calendar sync then picks it
up with no extra work.
