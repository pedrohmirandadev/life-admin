---
name: apple-calendar-sync
description: Use when connecting the app to Apple Calendar (iPhone, iPad, Mac) — choosing between a subscribed ICS feed, iCloud CalDAV write and native EventKit, generating valid iCalendar (RFC 5545), and keeping events private and in sync.
---

# Apple Calendar sync

All modules expose dated things as `TimedItem` (see CONTRACTS.md). This skill turns
`TimedItem[]` into events in Apple Calendar. App = source of truth; Apple Calendar = mirror.

## Choosing an approach

| | A. Subscribed ICS feed | B. iCloud CalDAV write | C. Native EventKit |
|---|---|---|---|
| Works with | web app / PWA / any backend | web app / any backend | native iOS/macOS app |
| Direction | one-way, read-only in Calendar | one-way write (two-way possible) | two-way on device |
| Alerts | **often stripped** by Apple for subscriptions — use app notifications | yes | yes |
| Freshness | Apple decides refresh (can be hours) | immediate | immediate |
| Credentials | none (secret URL) | Apple ID + **app-specific password** | OS permission prompt |
| Effort | low | medium | medium |

Default recommendation: **web → A** to start (fast, no credentials), add **B** if the user
wants alerts/instant updates. **Native iPhone → C.**

## A. Subscribed ICS feed
- Endpoint `GET /calendar/<token>.ics`, `Content-Type: text/calendar; charset=utf-8`.
- `<token>`: ≥128 bits random, stored hashed, revocable/rotatable from settings.
  No auth cookies needed — the token *is* the secret, so never log full URLs.
- Add `REFRESH-INTERVAL;VALUE=DURATION:PT1H` and `X-PUBLISHED-TTL:PT1H` (hints only).
- Calendar-level: `X-WR-CALNAME:Life Admin`, `X-WR-TIMEZONE:<user IANA tz>`.
- User adds it on iPhone via the Calendar app's "Add Subscription Calendar" (or Settings
  → Calendar → Accounts → Add Account → Other → Add Subscribed Calendar). Menu paths change
  between iOS versions — verify against Apple's support site when writing the in-app steps.
- `webcal://` link opens the subscribe dialog directly on Apple devices.

## B. iCloud CalDAV
- Server `https://caldav.icloud.com`. Auth: Basic with Apple ID + app-specific password
  (user creates it at account.apple.com; requires two-factor auth). Never ask for the real
  Apple ID password.
- Discovery: `PROPFIND /` → `current-user-principal` → `PROPFIND principal` →
  `calendar-home-set` → list calendars.
- Create a dedicated calendar ("Life Admin") with `MKCALENDAR`; never write into the
  user's personal calendars.
- One resource per item: `PUT <home>/<cal>/<uid>.ics` with `If-None-Match: *` on create,
  `If-Match: <etag>` on update; `DELETE` when the TimedItem disappears.
- Keep a sync table: `timedItemId → uid, etag, lastHash`. Only PUT when hash changed.
- Store the credential encrypted (OS keychain or the vault key service). Never in logs,
  env files committed to git, or error messages.

## C. Native EventKit (Swift)
- iOS 17+: `requestFullAccessToEvents()` with `NSCalendarsFullAccessUsageDescription`, or
  `requestWriteOnlyAccessToEvents()` with `NSCalendarsWriteOnlyAccessUsageDescription` if
  you never read events. Reminders app: `requestFullAccessToReminders()` +
  `NSRemindersFullAccessUsageDescription`.
- Create one `EKCalendar` for the app; save its `calendarIdentifier`.
- Map `timedItemId → eventIdentifier`; recurring → `EKRecurrenceRule`; alerts → `EKAlarm`.
- Listen to `EKEventStoreChanged` to detect user edits/deletes; app stays source of truth
  (re-create deleted items only if the user hasn't dismissed them).

## TimedItem → VEVENT mapping
| TimedItem | iCalendar |
|---|---|
| `id` | `UID:<id>@lifeadmin` (stable forever — never random per sync) |
| `title` | `SUMMARY` (privacy mode applied first) |
| `notes` | `DESCRIPTION` (privacy mode applied first) |
| `allDay=true`, `date` | `DTSTART;VALUE=DATE:20270314` + `DTEND;VALUE=DATE:20270315` |
| `allDay=false`, `dateTime`+`tz` | `DTSTART;TZID=<tz>:20270314T090000` (+ VTIMEZONE) or UTC `...Z` |
| `recurrence` | `RRULE:` as-is (already RFC 5545) |
| `alertsMinutesBefore` | one `VALARM` each: `TRIGGER:-PT<n>M`, `ACTION:DISPLAY` |
| `module` | `CATEGORIES:<module>` |
| `updatedAt` | `LAST-MODIFIED`, and bump `SEQUENCE` on changes |

## ICS correctness checklist (all modes)
- [ ] Lines end with **CRLF**; lines folded at 75 octets (continuation starts with a space).
- [ ] TEXT escaped: `\\` `\;` `\,` and newline → `\n`.
- [ ] Every VEVENT has `UID`, `DTSTAMP` (UTC), `DTSTART`.
- [ ] All-day `DTEND` is the **next** day (exclusive).
- [ ] Timezone: IANA id from user settings, never hardcoded; include `VTIMEZONE` for every
      TZID used, or emit UTC.
- [ ] Yearly Feb 29 events: `RRULE:FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=-1` (last day of Feb)
      unless the user picks Mar 1.
- [ ] `VCALENDAR` has `VERSION:2.0` and `PRODID`.
- [ ] Golden-file test + parse with an independent iCal library in tests.

## Privacy mode (default ON)
- Vault: `SUMMARY` = "<Doc type> expires" / "Start <doc type> renewal"; no numbers, names of
  files, or notes.
- Finance: "Bill due: <payee>" without amount unless the user enables amounts.
- Gifts: "<Name>'s birthday" / "Buy gift for <Name>"; ideas never go in the event.
