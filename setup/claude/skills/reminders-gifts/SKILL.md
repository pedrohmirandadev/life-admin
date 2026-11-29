---
name: reminders-gifts
description: Use when writing or reviewing reminders, recurrence, notifications, birthdays/occasions or gift planning in the Life Admin app — anything with dates, RRULEs, lead times, snooze, people and gift ideas.
---

# Reminders & gifts

## Recurrence & time (applies to every module)
- Recurrence is stored as an **RFC 5545 RRULE string**; expand with a maintained library
  (`rrule` for JS/TS, `EKRecurrenceRule`/`Calendar` for Swift). Never hand-roll expansion.
- Store recurring local events as **local date/time + IANA timezone** (e.g. what the user
  set in settings). Store one-off instants as UTC. Never hardcode a zone or assume DST rules.
- Edge cases to test: "monthly on the 31st" (falls back to month end), yearly on Feb 29,
  weekly across a DST change in a zone that has one, year boundary.
- Every TimedItem id is deterministic: `<module>:<entityId>:<kind>[:<occurrenceDate>]`.

## Reminder engine
- Aggregates all `TimedItemProvider`s; output sorted by start, deduped by id.
- **Idempotent scheduling**: notification id = TimedItem id + alert offset; re-scheduling
  replaces, never duplicates. Platform caps (e.g. iOS 64 pending local notifications) →
  schedule only the nearest N and top up on app open / background refresh.
- Actions: done · snooze (10 min, 1 h, tomorrow 9:00, custom) · skip this occurrence.
- Default alert lead per kind lives in settings; per-item override wins.
- Notification text follows the same privacy mode as calendar sync.

## Gifts
- **Person** (core): name, relationship, optional photo, notes. Shared with vault (doc owner).
- **Occasion**: person, type (birthday, anniversary, holiday, custom), date (+ optional year
  for age), RRULE (default yearly). Feb 29 → last day of Feb unless user chooses Mar 1.
- **GiftIdea**: person, occasion?, text, link?, `estimatedPriceMinor` + currency,
  status `idea | bought | given`, `boughtAt`, `givenAt`, notes.
- **Quick capture is the killer feature**: one text field, reachable from the home
  screen/widget/share sheet; parse "Ana: blue scarf" → person + idea; ask only if ambiguous.
- Budget per occasion type or per person/year; show remaining.
- Marking **bought** → offer `FinanceApi.recordExpense` (category Gifts, `linkedRef`
  `gifts:<ideaId>`); call at most once per idea (idempotent on linkedRef).
- Warn if a new idea resembles a past *given* gift for the same person.

## TimedItems from gifts
- `occasion`: all-day on the date, yearly, alert 1 day before.
- `buy_gift_by`: all-day at date − leadDays (default 14), only when no idea is `bought` yet
  for that occurrence.
