# Life Admin

Your personal app for **money and your house fund**, a **document vault**, **reminders** and **gifts**,
all showing up in **Apple Calendar**. **TypeScript + Next.js**, installs on your iPhone from Safari,
runs free on Cloudflare.

## What's in v1
| Area | What you can do |
|---|---|
| House fund / goals | Target + deadline → monthly amount (with expected return). Log each month; it re-plans and shows on track / behind. Prefilled: R$100k by Dec 2027, R$55k saved, 0.75%/month. |
| Money | Income/expenses by month, categories, bills & subscriptions (reminders 3/7 days before), subscription cost per year |
| Vault | Passport, IDs, insurance, warranties… Files and numbers are **encrypted on your phone** (AES‑256‑GCM) before upload. Expiry + "start renewal" reminders. Auto-locks after 2 min. |
| Gifts | People, birthdays and dates, quick capture ("Mãe: perfume"), bought → expense recorded once, "already gave this" warning |
| Reminders | Your own reminders (one-off or repeating) + a 90-day agenda of everything |
| Apple Calendar | Private subscription link: bills, deposit days, expiries, birthdays, "buy gift" dates, reminders |

## How it's built
```
app/            Next.js App Router pages (React, TypeScript) — exported as static files
components/     AppShell (login, tabs, dialogs), shared UI, forms
lib/            browser code: API client, money parsing, vault encryption, dates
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
npm run dev        # app on http://localhost:3000 (hot reload) + API on :8787, local SQLite — no Cloudflare needed
npm run check      # type-check + 20 tests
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
npm run deploy                                      # next build + wrangler deploy → https://life-admin.<you>.workers.dev
```
Then on your iPhone: open that link in **Safari → Share → Add to Home Screen**.
In the app: **More → Apple Calendar → Create link → Subscribe on this iPhone**.

Optional auto-deploy: push to a private GitHub repo and add the repo secrets `CLOUDFLARE_API_TOKEN`
and `CLOUDFLARE_ACCOUNT_ID`. `.github/workflows/deploy.yml` then checks and deploys on every push to `main`.

## Free-tier fit
Workers 100k requests/day · D1 500 MB · R2 10 GB. One person uses a tiny fraction of this.

## Next features (ready for the agents in `.claude/agents`)
- Push notifications on the iPhone (Web Push + Cron Trigger)
- Import Nubank statements (CSV/OFX) with duplicate detection
- Monthly budgets per category, snooze for reminders, encrypted export/backup

In Claude Code: `Use the architect agent and the parallel-build skill to add <feature>.`
