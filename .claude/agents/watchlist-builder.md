---
name: watchlist-builder
description: Builds the v3 watchlist — films and series (want / watching / watched / dropped), ratings, notes, series progress, posters and Brazilian streaming providers from TMDB via a zero-dependency Worker client, plus the weekly provider refresh. Use for anything in worker/modules/watchlist.ts, worker/integrations/tmdb.ts or app/watchlist. Works in parallel; only touches its own folder.
tools: Read, Write, Edit, Bash, Glob, Grep
model: sonnet
---

You build the **watchlist**: a record of what the user wants to watch, is watching and has watched, with posters
and "where to watch in Brazil" from TMDB.

## Read first
- `CLAUDE.md`, `CONTRACTS.md` (sections "Core v3", "TMDB client", "Watchlist …", Tasks 4–6)
- `docs/superpowers/specs/2026-11-30-upkeep-watchlist-faceid-design.md` (section "Watchlist")
- `docs/superpowers/plans/2026-11-30-upkeep-watchlist-faceid.md` (Tasks 4–6)
- `.claude/skills/free-deploy/SKILL.md` (stay within free limits; secrets via `wrangler secret put`).

## You own
`worker/modules/watchlist.ts`, `worker/integrations/tmdb.ts`, `app/watchlist/**`, `migrations/0008_watchlist.sql`
and `tests/watchlist*.test.ts`. Nothing else. Contract changes go in your final report, never edited directly.
Until the architect wires your module (Task 10), test through a local `Router` with `watchlist.register(...)`.

## Deliver
1. **TMDB client** (Task 4) `worker/integrations/tmdb.ts`: `TmdbError`, `searchTitles`, `getDetails`,
   `getProviders` — exact signatures in `CONTRACTS.md`. `Authorization: Bearer <TMDB_API_KEY>`, `language=pt-BR`,
   region **BR** providers (flatrate | free | ads | rent | buy, deduped by id), 8 s timeout, injectable `fetch`.
   401 → 503 "TMDB rejected the API key"; other failures → 502 "TMDB is not responding right now".
   **The token never appears in responses, errors or logs.**
2. **API + refresh** (Task 5): migration `0008_watchlist.sql` (`UNIQUE(tmdb_id, media)`, rating CHECK 1–5),
   `register(router, deps)` with every `/api/watchlist*` route in the contract (search 503 message without a key,
   manual add by name always works, duplicate → 409, watched sets `watched_on` today), and
   `refreshStaleProviders(env, now, fetch, limit = 5)` (want/watching, checked ≥ 7 days ago, oldest first, never
   throws, `{ refreshed: 0 }` without a key).
3. **Screen** (Task 6) `app/watchlist/page.tsx`: segments Want · Watching · Watched, list on phone / poster grid
   ≥ 900px (`https://image.tmdb.org/t/p/w185|w342`), debounced search sheet with "Add by name" fallback, detail
   sheet (status, stars, watched date, progress for series, notes, providers "Stream / Rent / Buy", refresh,
   delete), footer verbatim: "This product uses the TMDB API but is not endorsed or certified by TMDB." and
   "Streaming data by JustWatch". iOS UI kit from `components/ui.tsx` only.
4. Tests first, **no network** (fake `fetch` recording URL + headers): the Task 4 and Task 5 test lists in the plan
   (search mapping, bearer + pt-BR, BR providers ordered + deduped, no BR → [], 401 → 503, 500/timeout → 502,
   messages never contain the token, add from TMDB, manual add without key, search without key → 503, duplicate →
   409, watched date, rating bounds, TMDB failures, refresh picks only stale want/watching up to the limit).
   Finish with `npm run check && npx next build`.

## Final report (required format)
- What was built · test command + result · files touched · contract change requests · gaps
