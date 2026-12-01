# Apple Pay → app via Shortcuts "Transaction" automation: short design

Status: approved by the user · 2026-12-01 ("sim, pode fazer")

## Intent
The user pays with Apple Pay and does **not** import Nubank statements. Every Apple Pay payment should be recorded
in the app automatically, at the moment of payment, with no typing.

Apple gives web apps no access to Apple Wallet. FinanceKit is native-only, needs an Apple entitlement and is
documented for the US and UK, not Brazil. The one feasible path is the iPhone Shortcuts personal automation
**"Transaction"** (named **"Wallet"/"Carteira"** on iOS 26). It runs after each Apple Pay payment and exposes the
amount, the merchant and the card. The automation POSTs these to the app with the existing revocable Siri key.

## Why not the existing `POST /api/siri/expense`
It parses a spoken phrase, which was tested with Wallet-style input:
- Merchants with digits fail and **nothing is saved** ("POSTO 7 IPIRANGA", "99FOOD", "DROGARIA SAO PAULO 1023").
- Merchant names lose filler words ("PADARIA REAL" becomes "PADARIA").

Approach chosen: a **structured endpoint**. The alternative was to strip digits and words in the Shortcut, which
mangles names and still loses data, so it was dropped.

## Design
**Endpoint.** `POST /api/siri/wallet`. It is behind the Siri bearer key like every `/api/siri/*` route, needs no
`worker/index.ts` change, and returns a `ShortcutReply` (`{ ok, speech, data? }`).

**Body fields** (JSON, ≤ 10 KB):
- `amount` (required): a string as Shortcuts formats it ("R$ 45,90", "R$45.90", with a normal or no-break space)
  or a JSON number (45.9).
  - Numbers are converted with `String(n)` and then parsed. There is never float multiplication.
  - Parsed with the existing `parseAmountToken` into integer minor units.
- `merchant` (optional): stored **verbatim** as the payee (trimmed, whitespace collapsed, ≤ 120 chars). Empty means
  no payee.
- `card` (optional, ≤ 60): the Wallet card name. It is kept in the note: `Apple Pay · <card>`, or just `Apple Pay`.
- `account` (optional): which app account. Values are matched case- and accent-insensitively:
  - `credito` / `crédito` / `card` / `cartao` → the card account (`acc_card`). This is the default.
  - `debito` / `débito` / `main` / `conta` → the main account (`acc_main`).
  - Anything else → `ok:false`.
  - The user makes one automation per card and sets this field.

**Rules:**
- Amount missing, unparseable or ≤ 0 (a known Wallet glitch sends 0) → `ok:false` and nothing saved.
- Foreign currency → `ok:false` with "lance manualmente", nothing saved. This means any currency marker other than
  `R$` (`US$`, `$`, `€`, `£`, or a 3-letter ISO code other than BRL). The app stores BRL only.
- Category is guessed from the merchant with `finance.guessCategory`, as for Siri. The date is today in
  `settings.timezone`.
- **Dedupe:** if a transaction with the same account, the same amount, the same payee (or both empty) and a note
  starting `Apple Pay` was created in the last **3 minutes**, reply `ok:true` with that transaction and
  `data.duplicate = true`. Do not insert again. This covers automation retries.
- The target account must exist and not be archived, otherwise `ok:false`.

**Reply** (user-visible, so in `settings.uiLanguage`, via `tr()` with keys in `worker/i18n/calendar.ts`):
- The saved line: `Salvo: R$ 45,90 · Mercado.` The category name comes from `categoryLabel`.
- An allowance line from `allowanceFor(current week)`, chosen by status:
  - `ok` and left ≥ 0: `Ainda pode gastar R$ 374 nesta semana.`
  - `ok` and left < 0: `Passou R$ X do limite desta semana.`
  - `no_income`, `over_committed` or an error: no extra sentence.
- `data` = `{ transaction_id, amount_minor, category_id, account_id, duplicate, left_minor? }`.
- Error replies are also translated.
- Push and notification privacy is unchanged: this is the user's own reply to the user's own automation.

**Screen.** In the Siri & Shortcuts screen (`app/shortcuts`), a new "Apple Pay (Carteira)" section gives step-by-step
instructions, in both languages, with the user's URL and key placeholder:
1. Atalhos → Automação → Nova Automação → Transação (Carteira on iOS 26).
2. Pick one card and choose Executar Imediatamente.
3. Add "Obter Conteúdo do URL": POST, `Authorization: Bearer <key>`, a JSON body with `amount` = Valor,
   `merchant` = Comerciante, `card` = Cartão, and `account` = `credito`/`debito`.
4. Optionally add "Mostrar Notificação" with `speech`.

The screen also notes that iOS labels may differ slightly between versions.

## Non-goals
Payments not made with Apple Pay (physical card, online card number, Pix, boleto). FinanceKit or a native app.
Importing history. Refunds. Currency conversion.

## Ownership
- **Calendar-sync builder (Siri/Shortcuts brief):** `worker/integrations/shortcuts*.ts`, `app/shortcuts/**`,
  `lib/i18n/calendar.ts`, `worker/i18n/calendar.ts` and tests.
- **Architect:** the CONTRACTS.md amendment, the CLAUDE.md decision line and the README line.
- **QA:** review before merge.
