-- Life Admin schema v2: accounts, imports, budgets, recurring income, nudges, house plan,
-- market rates (CDI), push notifications and Shortcuts keys. Money stays INTEGER minor units.

-- ---------- accounts ----------
-- balance = anchor_balance_minor (known balance on anchor_date) + transactions dated after anchor_date.
-- Credit cards hold a negative balance (what you owe).
CREATE TABLE accounts (
  id                   TEXT PRIMARY KEY,
  name                 TEXT NOT NULL,
  type                 TEXT NOT NULL CHECK (type IN ('checking', 'savings', 'credit', 'cash', 'investment', 'other')),
  institution          TEXT,
  currency             TEXT NOT NULL,
  anchor_balance_minor INTEGER NOT NULL DEFAULT 0,
  anchor_date          TEXT,
  card_closing_day     INTEGER CHECK (card_closing_day BETWEEN 1 AND 31),
  card_due_day         INTEGER CHECK (card_due_day BETWEEN 1 AND 31),
  in_forecast          INTEGER NOT NULL DEFAULT 1,
  archived             INTEGER NOT NULL DEFAULT 0,
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL
);

INSERT INTO accounts (id, name, type, institution, currency, anchor_balance_minor, anchor_date, card_closing_day, card_due_day, in_forecast, archived, created_at, updated_at) VALUES
  ('acc_main', 'Nubank account', 'checking', 'Nubank', 'BRL', 0, NULL, NULL, NULL, 1, 0, '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('acc_card', 'Nubank card', 'credit', 'Nubank', 'BRL', 0, NULL, 3, 10, 1, 0, '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z');

ALTER TABLE transactions ADD COLUMN account_id TEXT REFERENCES accounts(id);
ALTER TABLE transactions ADD COLUMN import_ref TEXT;        -- dedupe key: OFX FITID, Nubank "Identificador", or a content hash
ALTER TABLE transactions ADD COLUMN import_batch_id TEXT;   -- lets an import be undone as a whole
UPDATE transactions SET account_id = 'acc_main' WHERE account_id IS NULL;
CREATE UNIQUE INDEX idx_tx_import ON transactions(account_id, import_ref) WHERE import_ref IS NOT NULL;
CREATE INDEX idx_tx_account_date ON transactions(account_id, date);

INSERT INTO categories (id, name, kind) VALUES
  ('cat_card_payment', 'Card bill payment', 'transfer'),
  ('cat_transfer', 'Transfer between accounts', 'transfer');

-- Learned "payee → category" rules. pattern = normalizePayee(payee).
CREATE TABLE category_rules (
  id          TEXT PRIMARY KEY,
  pattern     TEXT NOT NULL UNIQUE,
  category_id TEXT NOT NULL REFERENCES categories(id),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE TABLE import_batches (
  id             TEXT PRIMARY KEY,
  account_id     TEXT NOT NULL REFERENCES accounts(id),
  source         TEXT NOT NULL CHECK (source IN ('nubank_account_csv', 'nubank_card_csv', 'ofx')),
  file_name      TEXT,
  rows_new       INTEGER NOT NULL DEFAULT 0,
  rows_duplicate INTEGER NOT NULL DEFAULT 0,
  rows_error     INTEGER NOT NULL DEFAULT 0,
  created_at     TEXT NOT NULL,
  undone_at      TEXT
);

-- ---------- recurring bills, subscriptions and income ----------
-- Rebuilt to allow kind = 'income' (salary), yearly subscriptions, a paying account and a match pattern.
CREATE TABLE recurring_bills_v2 (
  id              TEXT PRIMARY KEY,
  payee           TEXT NOT NULL,
  amount_minor    INTEGER NOT NULL,               -- positive; income is money in, bills/subscriptions money out
  currency        TEXT NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('bill', 'subscription', 'income')),
  day_of_month    INTEGER NOT NULL CHECK (day_of_month BETWEEN 1 AND 31),
  interval_months INTEGER NOT NULL DEFAULT 1 CHECK (interval_months IN (1, 12)),
  start_date      TEXT NOT NULL,                  -- first occurrence on or after this date; yearly uses its month
  category_id     TEXT NOT NULL REFERENCES categories(id),
  account_id      TEXT REFERENCES accounts(id),   -- NULL = main checking account
  autopay         INTEGER NOT NULL DEFAULT 0,
  active          INTEGER NOT NULL DEFAULT 1,
  match_pattern   TEXT,                           -- normalizePayee() of how it shows up on statements
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
INSERT INTO recurring_bills_v2 (id, payee, amount_minor, currency, kind, day_of_month, interval_months, start_date, category_id, account_id, autopay, active, match_pattern, created_at, updated_at)
  SELECT id, payee, amount_minor, currency, kind, day_of_month, 1, start_date, category_id, NULL, autopay, active, NULL, created_at, updated_at
    FROM recurring_bills;
DROP TABLE recurring_bills;
ALTER TABLE recurring_bills_v2 RENAME TO recurring_bills;

-- ---------- budgets ----------
-- One standing monthly limit per category, from start_month on. rollover = carry unspent/overspent forward.
CREATE TABLE budgets (
  id          TEXT PRIMARY KEY,
  category_id TEXT NOT NULL UNIQUE REFERENCES categories(id),
  limit_minor INTEGER NOT NULL CHECK (limit_minor > 0),
  currency    TEXT NOT NULL,
  rollover    INTEGER NOT NULL DEFAULT 0,
  start_month TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

-- ---------- nudges (computed by modules; only the user's dismiss/snooze is stored) ----------
CREATE TABLE nudge_state (
  id         TEXT PRIMARY KEY,                    -- the nudge's deterministic id
  status     TEXT NOT NULL CHECK (status IN ('dismissed', 'snoozed')),
  until_date TEXT,                                -- snoozed until this local date
  updated_at TEXT NOT NULL
);

-- ---------- savings goals: automatic CDI-based return ----------
ALTER TABLE savings_goals ADD COLUMN return_mode TEXT NOT NULL DEFAULT 'fixed' CHECK (return_mode IN ('fixed', 'cdi'));
ALTER TABLE savings_goals ADD COLUMN cdi_percent TEXT NOT NULL DEFAULT '1';     -- decimal: '1' = 100% of CDI
ALTER TABLE savings_goals ADD COLUMN tax_mode TEXT NOT NULL DEFAULT 'taxed' CHECK (tax_mode IN ('taxed', 'exempt'));

-- Public market rates fetched from the Banco Central do Brasil (SGS API). Values are decimal strings.
CREATE TABLE rates (
  key        TEXT PRIMARY KEY,                    -- 'cdi_annual' | 'selic_annual'
  value      TEXT NOT NULL,                       -- e.g. '0.149' = 14.9% a year
  date       TEXT NOT NULL,                       -- reference date of the value (YYYY-MM-DD)
  source     TEXT NOT NULL,
  fetched_at TEXT NOT NULL
);

-- ---------- house plan (single row) ----------
CREATE TABLE house_plan (
  id                 TEXT PRIMARY KEY CHECK (id = 'main'),
  price_minor        INTEGER,
  purchase_month     TEXT,
  goal_id            TEXT REFERENCES savings_goals(id) ON DELETE SET NULL,
  fgts_balance_minor INTEGER NOT NULL DEFAULT 0,
  fgts_balance_date  TEXT,
  fgts_monthly_minor INTEGER NOT NULL DEFAULT 0,  -- employer deposit (8% of gross salary)
  use_fgts           INTEGER NOT NULL DEFAULT 1,
  loan_rate_year     TEXT NOT NULL DEFAULT '0.115',
  loan_years         INTEGER NOT NULL DEFAULT 30 CHECK (loan_years BETWEEN 1 AND 35),
  amortization       TEXT NOT NULL DEFAULT 'sac' CHECK (amortization IN ('sac', 'price')),
  gross_income_minor INTEGER,
  closing_costs_rate TEXT NOT NULL DEFAULT '0.05',
  max_income_share   TEXT NOT NULL DEFAULT '0.3',
  min_down_share     TEXT NOT NULL DEFAULT '0.2',
  updated_at         TEXT NOT NULL
);

-- ---------- push notifications ----------
CREATE TABLE push_subscriptions (
  id          TEXT PRIMARY KEY,
  endpoint    TEXT NOT NULL UNIQUE,
  p256dh      TEXT NOT NULL,
  auth        TEXT NOT NULL,
  label       TEXT,
  created_at  TEXT NOT NULL,
  last_ok_at  TEXT,
  failures    INTEGER NOT NULL DEFAULT 0
);

-- One row per notification ever sent, so re-running the hourly job never sends twice.
CREATE TABLE push_log (
  key     TEXT PRIMARY KEY,                       -- e.g. 'alert:<agendaItemId>:<offset>' or 'nudge:<nudgeId>'
  sent_at TEXT NOT NULL
);

-- ---------- Siri / Shortcuts keys ----------
CREATE TABLE api_tokens (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,              -- sha256 hex; the key itself is shown once and never stored
  created_at   TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at   TEXT
);
