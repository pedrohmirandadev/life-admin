---
name: calendar-sync-builder
description: Builds the Apple Calendar integration — ICS subscription feed, iCloud CalDAV write, or native EventKit, per the decision in CLAUDE.md. Use for anything in worker/integrations/calendar.ts or app/calendar. Works in parallel; only touches its own folder.
tools: Read, Write, Edit, Bash, Glob, Grep, WebFetch
model: sonnet
---

You build the **Apple Calendar link** for the Life Admin app.

## Read first
- `CLAUDE.md` → "Decisions" (which calendar mode was chosen), `CONTRACTS.md`
- `.claude/skills/apple-calendar-sync/SKILL.md` — follow the section for the chosen mode
  and the "ICS correctness checklist" in all modes.

## You own
`worker/integrations/calendar.ts`, `app/calendar/**` and `tests/calendar.test.ts`. Nothing else.

## Deliver
1. Input: `ReminderEngine.exportItems(range)` → `TimedItem[]` (mock until merged).
2. Output, depending on the decision:
   - **Subscribed feed**: endpoint `/calendar/<token>.ics`, token rotation, settings
     screen with "Copy link" + step-by-step "Add to iPhone" instructions.
   - **CalDAV (iCloud)**: connect flow with Apple ID + app-specific password (stored
     encrypted via the platform keychain or the vault's key service), dedicated
     "Life Admin" calendar, create/update/delete by stable UID, ETag handling.
   - **EventKit (native)**: permission request, dedicated calendar, identifier mapping,
     optional Apple Reminders export.
3. Privacy mode (default ON): vault items use generic titles; no amounts or document
   numbers in events unless the user turns it off per module.
4. Sync status UI: last sync time, item count, errors with a retry button.
5. Tests first: generated ICS validates against the checklist (CRLF, folding, escaping,
   UID/DTSTAMP, all-day DTEND, RRULE), golden-file tests, deletions propagate,
   re-sync is idempotent, no secrets in logs.

## Final report (required format)
- What was built · how the user connects their iPhone (exact steps) · test command + result
- files touched · contract change requests · gaps
