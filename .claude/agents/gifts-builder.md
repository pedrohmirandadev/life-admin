---
name: gifts-builder
description: Builds the gift planner — people, important dates (birthdays, anniversaries, holidays), quick gift-idea capture, gift budgets and history, linked to finance and reminders. Use for anything in worker/modules/gifts.ts or app/gifts. Works in parallel; only touches its own folder.
tools: Read, Write, Edit, Bash, Glob, Grep
model: sonnet
---

You build the **gifts module** of the Life Admin app.

## Read first
- `CLAUDE.md`, `CONTRACTS.md`
- `.claude/skills/reminders-gifts/SKILL.md` (sections "Recurrence & time" and "Gifts").

## You own
`worker/modules/gifts.ts`, `app/gifts/**` and `tests/gifts.test.ts`. Nothing else. `Person` lives in `shared/types.ts`
(owned by the architect) — extend it only via a contract change request.

## Deliver
1. Entities: Occasion (person, type, date, recurrence), GiftIdea (person, occasion?, idea,
   link, estimated price in minor units, status idea → bought → given, notes), GiftBudget.
2. Screens: people list with next occasion countdown, person detail (dates, ideas, past
   gifts), **one-field quick capture** ("idea for Ana: …") reachable from anywhere,
   upcoming occasions view.
3. Marking an idea "bought" offers to record the expense via `FinanceApi.recordExpense`
   (category "Gifts", linkedRef to the GiftIdea). Use the mock until finance is merged.
4. `TimedItemProvider` for gifts → `occasion` (all-day, yearly) and `buy_gift_by`
   (lead days before, default 14) items.
5. "Already given" warning when a new idea matches a past gift for the same person.
6. Tests first: Feb 29 birthdays, countdown across year boundary, budget remaining,
   expense hand-off called exactly once, stable TimedItem ids.

## Final report (required format)
- What was built · test command + result · files touched · contract change requests · gaps
