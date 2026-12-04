---
name: free-deploy
description: Use when choosing where to host, deploying, or configuring the Life Admin app at zero cost — Cloudflare Workers + D1 + R2 as an installable iPhone web app (PWA), with push notifications and the Apple Calendar feed.
---

# Free deployment (R$ 0 / month)

## Default stack (decided unless the user overrides)
| Need | Free service | Free limit (verify at setup — limits change) |
|---|---|---|
| App + API | Cloudflare **Workers** (static assets + API in one Worker) | 100k requests/day, 10 ms CPU/request |
| Database | Cloudflare **D1** (SQLite) | 500 MB per DB, 5 GB per account; daily row read/write caps, queries fail past them until midnight UTC |
| Encrypted document files | Cloudflare **R2** | 10 GB storage, 1M writes, 10M reads per month, free egress |
| Reminders / push | Worker **Cron Trigger** + Web Push (VAPID) | within Worker limits |
| Apple Calendar | ICS feed served by the Worker (`/calendar/<token>.ics`) | within Worker limits |
| Domain | `<name>.workers.dev` subdomain | free |
| Code + CI | GitHub (private repo) + GitHub Actions tests; Cloudflare Workers Builds deploys on push to `main` | free tier |

A single person's usage sits far under all of these. Still: add a usage check that warns
at 70% of any daily limit.

## Why not a native iPhone app
Free Xcode signing ("Personal Team") apps expire after 7 days and must be reinstalled;
App Store/TestFlight need the paid Apple Developer Program (99 USD/year). So: **PWA first**.
Native can come later reusing the same API.

## PWA requirements on iPhone
- `manifest.webmanifest` (name, icons 192/512, `display: standalone`, `id`, `start_url`).
- Service worker for offline shell + push.
- User installs via Safari → Share → **Add to Home Screen**. Web Push only works for
  Home Screen web apps (iOS/iPadOS 16.4+) and permission must be requested from a tap.
- Every push must show a visible notification (no silent pushes) or Safari revokes permission.
- Keep `localStorage` for UI prefs only; data lives in D1 (IndexedDB cache for offline).

## Security on the free tier
- Auth: single user → passkey (WebAuthn) or email magic link; protect all routes except the
  ICS feed (token-protected) and static assets.
- Vault files are **encrypted in the browser** (WebCrypto AES-GCM, key from Argon2id/PBKDF2
  passphrase) **before** upload to R2 — Cloudflare only ever stores ciphertext.
- Secrets (VAPID private key, session secret) via `wrangler secret put`, never in git.
- D1 backups: nightly Cron exports to R2 (encrypted); D1 Time Travel gives 7 days on free.

## Deploy steps (for the agent to automate)
1. `npm create cloudflare@latest` (Workers + static assets), add `wrangler.toml` bindings:
   `DB` (D1), `VAULT` (R2), cron `0 * * * *` for reminder dispatch.
2. `wrangler d1 create life-admin` → migrations in `migrations/`.
3. `wrangler r2 bucket create life-admin-vault`.
4. `wrangler secret put VAPID_PRIVATE_KEY` etc.
5. GitHub Action on push to `main`: test → `wrangler deploy`.
6. Note: Cloudflare may require a payment method on file to enable R2 even on the free tier —
   check at setup and tell the user before they add one; set a spending alert to R$0/US$0.
