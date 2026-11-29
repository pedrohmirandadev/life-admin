# Contracts — Status: frozen v1 (matches the v1 implementation)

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

## Contract change log
- v0 — initial draft shipped with the agent kit.
- v0.1 — added SavingsGoal, GoalContribution, goal_deposit / goal_checkin TimedItems.
- v1 — TimedItem uses date + time; providers return series; SQL schema in migrations/0001_init.sql is the source of truth for columns.
