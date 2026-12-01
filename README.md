# Life Admin

Your personal app for **money and your house fund**, a **document vault**, **reminders** and **gifts**,
all showing up in **Apple Calendar**. **TypeScript + Next.js**, installs on your iPhone from Safari,
runs free on Cloudflare.

## What's in it
| Area | What you can do |
|---|---|
| Home | **What's left to spend this week** (from the weekly allowance), house fund ring, this month's spending vs budget, lowest balance in the next 30 days, nudges worth a look, upkeep **due soon**, what's coming up. Two columns on a computer. |
| Money | Accounts with balances (Nubank account + card), **Nubank import** (CSV or OFX — any bank's OFX works) with preview, duplicate detection and undo, categories learned from your corrections, **monthly budgets** per category (optional rollover), bills, subscriptions and **salary**, a **30-day forecast**, and **subscription nudges** (new subscription spotted, price went up, renews in 7 days). |
| Weekly review | Every Sunday (from the hour you choose): a **weekly allowance** that sets bills, subscriptions and goal deposits aside first and splits what's left across the days of the month (unspent money carries to the next week; bill payments are matched once and never count as spending), spending by category, budgets to watch, a forecast warning, goals, the next 7 days and quick tidy-ups (uncategorised purchases, unmatched bills). Plus **Month in review** (on the 1st) and **Year in review** (1 January). Pushes never contain amounts. |
| House | House fund plan (re-plans every month), **FGTS** balance and projection, **house simulator** (what price you can buy in a given month, SAC vs Price installments, closing costs, 30%-of-income and 20%-down rules), return estimated from the **CDI rate fetched daily from the Banco Central**. |
| Vault | Passport, IDs, insurance, warranties… Files and numbers are **encrypted on your device** (AES‑256‑GCM) before upload. Expiry + "start renewal" reminders. Auto-locks after 2 min. |
| Home & Car · Health | Upkeep checklists from templates (AC filter, oil change, IPVA, licensing, dentist, vaccines…): due by date **or km** (whichever comes first), "Done" logs date, cost and odometer and moves the next due. Health items show as a generic title ("Health appointment") in calendar and notifications unless you opt in. **Pets** (dog, cat, other) have their own vaccines, flea and deworming templates. |
| Renewals | One list of everything that renews or expires: vault documents, insurance, taxes, plans. Overdue on top. |
| Watchlist | Films and series to watch (Want · Watching · Watched), searched on **TMDB**, with where each one streams in Brazil (refreshed weekly). Works without a TMDB key by adding titles by name. |
| Security | **Face ID** passkeys to sign in and to unlock the vault (iOS 18+ for the vault); the app **locks itself** after 5 minutes away (1–60, your choice). Password and vault passphrase always keep working. |
| Gifts | People **and pets**, birthdays and dates, quick capture ("Mãe: perfume"), bought → expense recorded once, "already gave this" warning |
| Reminders | Your own reminders (one-off or repeating) + a 90-day agenda of everything |
| Notifications | **Push notifications** on the iPhone (installed app) and computer for bills, renewals, deposits, expiries, birthdays and important nudges. Sent by an hourly job. |
| Siri & Shortcuts | "Hey Siri, expense" → "45,90 mercado". Also: month summary, new reminder, gift idea, house fund status. Uses a revocable key. |
| Apple Pay | Apple Pay → **automatic expense** via the Shortcuts 'Transação/Carteira' automation; setup steps in Siri & Shortcuts. |
| Apple Calendar | Private subscription link: bills, deposit days, expiries, birthdays, "buy gift" dates, reminders |

Looks like a native iPhone app; **Appearance** is System, Light or Dark per device. **English or Português** (Settings →
Language): screens, notifications and Apple Calendar titles switch at once; numbers and money follow the number format.
On a computer it gets a Mac-style sidebar.
On a Mac, Safari → File → **Add to Dock** installs it as its own window.

## How it's built
```
app/            Next.js App Router pages (React, TypeScript) — exported as static files
components/     AppShell (login, tabs, dialogs), shared UI, forms
lib/            browser code: API client, money parsing, vault encryption, dates, i18n dictionaries (lib/i18n), theme
shared/types.ts types shared by the app and the API
worker/         Cloudflare Worker (TypeScript): /api, /calendar feed, serves the built app
migrations/     D1 (SQLite) schema
tests/          node --test suites (Node runs .ts directly)
scripts/        local API server + Node stand-ins for D1/R2, `npm run dev`
.claude/        agents and skills for building the next features
```
`next build` produces `out/`; one Cloudflare Worker serves it together with the API.
No server-side rendering is needed for a single-user app, so everything fits the free plan.

## First time on your Mac
Needs Node 22.18 or newer (`node -v`; if older: `nvm install 22 && nvm use 22`).
```bash
cd ~/dev/life-admin
bash setup/install.sh     # moves agents/skills into .claude/, CI into .github/, sets a password, npm install, checks, git init
```

## Day to day
```bash
npm run dev        # app on http://localhost:3000 (hot reload; PORT=3100 npm run dev for another port) + API on :8787, local SQLite
npm run check      # type-check + no untranslated screen text (check-i18n) + all tests
npm run preview    # production build served locally on :8787
```

## Put it online for free (Cloudflare)
One-time setup, about 15 minutes:
```bash
npx wrangler login                                  # opens the browser; free account is fine
npx wrangler d1 create life-admin                   # copy the database_id into wrangler.toml
npx wrangler r2 bucket create life-admin-vault      # Cloudflare may ask you to add a card to enable R2 (free tier still applies)
npx wrangler d1 migrations apply life-admin --remote
npx wrangler secret put APP_PASSWORD                # your login password
npx wrangler secret put SESSION_SECRET              # paste 40+ random characters (e.g. `openssl rand -base64 48`)
node scripts/vapid-keys.ts                          # prints a key pair for push notifications, then:
npx wrangler secret put VAPID_PUBLIC_KEY
npx wrangler secret put VAPID_PRIVATE_KEY
npx wrangler secret put VAPID_SUBJECT               # e.g. mailto:you@example.com
npx wrangler secret put TMDB_API_KEY                # optional: TMDB v4 "API Read Access Token" for watchlist search
npm run deploy                                      # next build + wrangler deploy → https://life-admin.<you>.workers.dev
```
Then on your iPhone: open that link in **Safari → Share → Add to Home Screen**.
In the app: **More → Apple Calendar → Create link → Subscribe on this iPhone**,
**More → Notifications → Turn on notifications** (only works from the Home Screen app), and
**More → Siri & Shortcuts → Create key**, then follow the steps shown to build each Shortcut.

**Automatic deploys:** Cloudflare **Workers Builds** is connected to this repo (Worker → Settings → Build,
production branch `main`). Every push to `main` runs:
- build command `npm run check && npm run build` (a failing test stops the deploy; Node version from `.node-version`)
- deploy command `npx wrangler d1 migrations apply life-admin --remote && npx wrangler deploy` (migrations first)

If a migration fails with a permission error, give the build's API token **Account · D1 · Edit**.
`.github/workflows/test.yml` only runs the type-check, tests and build on pushes and pull requests; it never deploys.
The secrets `APP_PASSWORD`, `SESSION_SECRET`, the VAPID keys and `TMDB_API_KEY` live in Cloudflare
(Worker → Settings → Variables and Secrets, or `wrangler secret put`), not in GitHub.

## Free-tier fit
Workers 100k requests/day · D1 500 MB · R2 10 GB · Cron Triggers included (one hourly job). Apple delivers web push for free;
the Banco Central data API is public and free. One person uses a tiny fraction of all of this.

## Next features
- Encrypted export/backup, snooze for reminders, generic CSV import with column mapping
- Split transactions, multi-currency accounts

In Claude Code: `Use the architect agent and the parallel-build skill to add <feature>.`
