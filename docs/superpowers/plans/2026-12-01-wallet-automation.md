# Apple Pay → app (Shortcuts "Transaction" automation) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> Project workflow on top:
> - Tasks 1–2: one builder (calendar-sync-builder, Siri/Shortcuts brief) in a worktree.
> - Task 3: architect, in parallel (different files).
> - Then `qa-guardian`, merge, PR, deploy.

**Goal:** Record every Apple Pay payment in the app automatically through an iPhone Shortcuts automation that POSTs amount, merchant and card to a new structured endpoint.

**Architecture:**
- New pure helpers in `worker/integrations/shortcuts-parse.ts` read the Wallet fields.
- A new handler in `worker/integrations/shortcuts.ts` registers `POST /api/siri/wallet` behind the existing Siri bearer key. It inserts via `finance.insertTransaction`, dedupes retries within 3 minutes, and replies in the UI language with this week's allowance.
- The Siri & Shortcuts screen gets a step-by-step section.

**Tech Stack:** TypeScript, Cloudflare Worker (zero runtime deps), D1, Next.js static export, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-01-wallet-automation-design.md`

## Global Constraints
- Money = integer minor units. Number amounts are converted with `String(n)` + `parseAmountToken`, never multiplied as floats.
- BRL only. Any currency marker other than `R$` (`US$`, `$`, `€`, `£`, `¥`, or a 3-letter ISO code other than `BRL`) is rejected and nothing is saved.
- Date = `todayIn(settings.timezone)`. The note is `Apple Pay · <card>`, or `Apple Pay` when no card is given.
- Merchant is stored verbatim: trimmed, inner whitespace collapsed to one space, ≤ 120 chars. Card ≤ 60 chars.
- Dedupe window: **180 seconds**. Match on the same `account_id`, the same `amount_minor`, `COALESCE(payee,'')`, `note LIKE 'Apple Pay%'`, not deleted, and `created_at` within the window.
- Replies use `tr(settings, 'calendar.wallet.*')` (keys in `worker/i18n/calendar.ts`, en + pt). Screen text uses `useT()` with keys in `lib/i18n/calendar.ts`. `check-i18n` must pass.
- Builder-owned files only: `worker/integrations/shortcuts*.ts`, `app/shortcuts/**`, `lib/i18n/calendar.ts`, `worker/i18n/calendar.ts`, `tests/shortcuts*.test.ts`. No change to `worker/index.ts` (`/api/siri/*` is already bearer-authenticated).
- `npm run check` and `npx next build` pass. Commits end with:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` and `Claude-Session: https://claude.ai/code/session_01VhdFQuMExqkNbUoE9xMecS`.

## Review Focus
1. **`R$` followed by a no-break space, thousands separators, or a JSON number** (`"R$ 1.234,56"`, `"R$45.90"`, `45.9`, `1234.56`) → 123456, 4590, 4590, 123456. *(Task 1: `wallet amounts`.)*
2. **Merchants with digits or filler words** (`POSTO 7 IPIRANGA`, `99FOOD`, `PADARIA REAL`, `CASA DE CARNES`) → saved exactly as sent. *(Task 1: `merchant kept verbatim`.)*
3. **The automation firing twice for one payment** → one row, and the second reply has `data.duplicate = true`. A genuine identical purchase 4 minutes later → two rows. *(Task 1: `dedupe window`.)*
4. **A purchase abroad** (`"US$ 10,00"`, `"$10.00"`, `"€ 5,00"`, `"EUR 5,00"`) → `ok:false`, nothing saved, Portuguese message when `uiLanguage = pt-BR`. *(Task 1: `foreign currency is not saved`.)*
5. **The known Wallet glitch: empty merchant and amount 0** (`""`, `"R$ 0,00"`, `0`, missing) → `ok:false`, nothing saved. An empty merchant with a valid amount is saved with a null payee. *(Task 1: `zero or missing amount`.)*

---

### Task 1: Structured Wallet endpoint (builder)

**Files:**
- Modify: `worker/integrations/shortcuts-parse.ts`, `worker/integrations/shortcuts.ts`, `worker/i18n/calendar.ts`
- Test: `tests/shortcuts-wallet.test.ts` (new)

**Interfaces — Consumes:** `parseAmountToken` (shortcuts-parse), `finance.insertTransaction`, `finance.guessCategory`, `categoryLabel(settings, id, name)` (`worker/modules/finance-insights.ts`), `allowanceFor(env, settings, weekStart)` and `mondayOf(date)` (`worker/modules/review-allowance.ts`), `speakMoney`, `reply`, `safe` (shortcuts.ts), `tr` (`worker/core/i18n.ts`), `todayIn`.

**Produces** (in `shortcuts-parse.ts`):
- `export type WalletAmount = { ok: true; minor: number } | { ok: false; reason: 'missing' | 'invalid' | 'zero' | 'foreign' }`
- `export function parseWalletAmount(input: unknown): WalletAmount`
  - **Number input:** not finite → `invalid`; ≤ 0 → `zero`; otherwise `String(n)` is parsed.
  - **String input:** trimmed; empty → `missing`.
  - **Foreign check** on the raw string: `/US\$|€|£|¥|(^|[^R])\$|\b(?!BRL\b)[A-Z]{3}\b/` → `foreign`.
  - **Parsing:** remove `BRL`, then `parseAmountToken`. A throw → `invalid`; 0 → `zero`.
  - **Any other type** → `missing`.
- `export function walletAccount(input: unknown): 'acc_card' | 'acc_main' | null`
  - The input is lower-cased and accents are stripped first.
  - undefined, null or `''` → `'acc_card'`.
  - {credito, credit, card, cartao} → `'acc_card'`.
  - {debito, debit, main, conta} → `'acc_main'`.
  - Anything else → `null`.
- `export function cleanWalletText(input: unknown, max: number): string | null`: a non-string or empty result → `null`; otherwise trimmed, whitespace collapsed, `.slice(0, max)`.

**Endpoint** `POST /api/siri/wallet`, body `{ amount, merchant?, card?, account? }`, registered with `router.post('/api/siri/wallet', safe(wallet))`.
- **Body checks, in order** (each failure returns `ok:false`, reply status 200, nothing saved):
  - body not JSON or over 10 KB → `calendar.wallet.bad_request`;
  - amount `missing` / `invalid` / `zero` / `foreign` → `calendar.wallet.missing_amount` / `invalid_amount` / `zero_amount` / `foreign`;
  - `walletAccount` null → `calendar.wallet.bad_account`;
  - account row missing or archived → `calendar.wallet.no_account`.
- **Dedupe query** (Global Constraints). On a hit, reply `ok:true` with the saved text and `data.duplicate = true`. Do not insert.
- **Insert:** amount `-minor`, category from `guessCategory(env, payee, -minor)`, date today, note `Apple Pay · <card>` or `Apple Pay`.
- **Reply speech:** `tr('calendar.wallet.saved', { amount: speakMoney(minor), category })`, where `category = categoryLabel(settings, categoryId, name)`. Then, if `allowanceFor(env, settings, mondayOf(today))` has status `ok`:
  - left ≥ 0 → `' ' + tr('calendar.wallet.left', { amount })`;
  - left < 0 → `' ' + tr('calendar.wallet.over', { amount: |left| })`.
  - If the allowance call throws, skip the extra sentence.
- **Reply data:** `{ transaction_id, amount_minor: -minor, category_id, account_id, duplicate, left_minor? }`.
- **pt copy** (en equivalents in `en`):
  - saved: `"Salvo: {amount} · {category}."`
  - left: `"Ainda pode gastar {amount} nesta semana."`
  - over: `"Passou {amount} do limite desta semana."`
  - zero_amount: `"O valor veio zerado; nada foi salvo."`
  - foreign: `"Compra em outra moeda: lance manualmente no app."`
  - bad_account: `"Conta desconhecida: use credito ou debito."`
  - no_account: `"Não encontrei essa conta no app."`
  - missing_amount / invalid_amount / bad_request: short, natural pt.

- [ ] **Step 1: Write failing tests** in `tests/shortcuts-wallet.test.ts`. Use the D1 shim plus `handle()`, and create a Siri key the way `tests/shortcuts.test.ts` does.
  - **`wallet amounts`:** the `parseWalletAmount` table from Review Focus 1, plus `"45,90"`→4590 and `"R$ 0,50"`→50.
  - **`foreign currency is not saved`:** Review Focus 4 through the API. Check the row count is unchanged and the pt message appears with `uiLanguage = pt-BR`.
  - **`zero or missing amount`:** Review Focus 5.
  - **`merchant kept verbatim`:** Review Focus 2. Check `payee` in the DB.
  - **`account mapping`:**
    - default → `acc_card`;
    - `"débito"` → `acc_main`;
    - `"Crédito"` → `acc_card`;
    - `"poupança"` → `ok:false`;
    - archived `acc_card` → `no_account`.
  - **`dedupe window`:** Review Focus 3. Age the first row's `created_at` by 240 s via SQL for the second case.
  - **`note and category`:**
    - the note is `Apple Pay · Nubank`, or `Apple Pay` without a card;
    - the category is guessed (seed a category rule);
    - the date is today in `settings.timezone`.
  - **`reply speech and allowance`:**
    - in pt-BR with monthly income set: the speech contains `Salvo:` and `Ainda pode gastar`;
    - without income: there is no allowance sentence;
    - in en: `Saved`.
  - **`requires the Siri key`:** no bearer → 401; a session cookie alone → 401.
- [ ] **Step 2: Run** `node --test tests/shortcuts-wallet.test.ts` → FAIL.
- [ ] **Step 3: Implement** the helpers, the handler, the registration and the dictionary keys.
- [ ] **Step 4: Run** `npm run check` → PASS (existing `/api/siri/expense` tests unchanged).
- [ ] **Step 5: Commit** `siri: structured Apple Pay endpoint for the Wallet automation`.

### Task 2: "Apple Pay (Carteira)" instructions on the Siri & Shortcuts screen (builder)

**Files:** Modify `app/shortcuts/page.tsx`, `lib/i18n/calendar.ts`.

- [ ] **Step 1:** Add a section after the existing shortcuts. It uses the same `Rich` / `<code>` styling, the user's real origin for the URL and the `<sua chave>` placeholder. It has numbered steps:
  1. Atalhos → **Automação** → **Nova Automação** → **Transação** (**Carteira** on iOS 26).
  2. Choose **one card**, then **Executar Imediatamente** (and switch off "Notificar ao Executar" if wanted).
  3. Add **Obter Conteúdo do URL**:
     - URL `<origin>/api/siri/wallet`
     - Método **POST**
     - Cabeçalhos `Authorization` = `Bearer <sua chave>`
     - Corpo **JSON**: `amount` = Entrada do Atalho → **Valor**; `merchant` = **Comerciante**; `card` = **Cartão**; `account` = text `credito` (or `debito` for a debit card).
  4. Optional: **Obter Valor do Dicionário** `speech` → **Mostrar Notificação**.
  5. Repeat for each card.

  Below the steps, add notes:
  - only Apple Pay payments are captured (not the physical card, online card numbers, Pix or boleto);
  - iOS labels can differ slightly by version;
  - a zero or foreign-currency payment is not saved and the notification says why.

  All text goes through `t()` with natural pt-BR plus the en version. Field names that must be typed exactly (`amount`, `merchant`, `card`, `account`, `credito`, `debito`, the URL) stay literal inside `<code>`.
- [ ] **Step 2: Run** `node scripts/check-i18n.ts app/shortcuts && npm run check && npx next build` → PASS.
- [ ] **Step 3: Commit** `shortcuts: Apple Pay (Carteira) automation guide`.

### Task 3: Contract and docs (architect, in parallel with Tasks 1–2)

**Files:** `CONTRACTS.md` (append a "v4.2 amendments" section and a change-log line), `CLAUDE.md` (a Decisions line), `README.md` (one feature line).

- [ ] **Step 1:** Record `POST /api/siri/wallet` exactly as in Task 1: body, account mapping, BRL-only, the 180 s dedupe, the note format, the reply keys and `data` shape, the bearer-only auth, and the helpers `parseWalletAmount`, `walletAccount` and `cleanWalletText`.
- [ ] **Step 2: CLAUDE.md Decisions:**
  "Apple Pay → Shortcuts 'Transação/Carteira' automation → `/api/siri/wallet` (structured; merchant verbatim; one automation per card; dedupe 3 min; foreign currency skipped). No FinanceKit (native-only, not in Brazil)."
- [ ] **Step 3: Commit** `contract: v4.2 — Apple Pay wallet endpoint`.

### Task 4: Review and ship (orchestrator)
- [ ] `qa-guardian` reviews the builder branch. Fix and re-review until it is approved.
- [ ] Merge into `claude/funny-clarke-cxjq55`, then run `npm run check && npx next build` and push.
- [ ] Open a PR into `main` and merge it (the user approved the PR and deploy). Watch the Workers Build.
