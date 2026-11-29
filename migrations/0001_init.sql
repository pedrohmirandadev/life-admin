-- Life Admin schema v1. Money columns are INTEGER minor units (centavos).

CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE people (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  relationship TEXT,
  notes        TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

-- ---------- finance ----------
CREATE TABLE categories (
  id   TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('expense', 'income', 'transfer'))
);

INSERT INTO categories (id, name, kind) VALUES
  ('cat_housing', 'Housing', 'expense'),
  ('cat_utilities', 'Utilities', 'expense'),
  ('cat_groceries', 'Groceries', 'expense'),
  ('cat_eating_out', 'Eating out', 'expense'),
  ('cat_transport', 'Transport', 'expense'),
  ('cat_health', 'Health', 'expense'),
  ('cat_education', 'Education', 'expense'),
  ('cat_subscriptions', 'Subscriptions', 'expense'),
  ('cat_shopping', 'Shopping', 'expense'),
  ('cat_gifts', 'Gifts', 'expense'),
  ('cat_travel', 'Travel', 'expense'),
  ('cat_fees', 'Fees & taxes', 'expense'),
  ('cat_other', 'Other', 'expense'),
  ('cat_income', 'Income', 'income'),
  ('cat_savings', 'Savings transfer', 'transfer');

CREATE TABLE transactions (
  id           TEXT PRIMARY KEY,
  date         TEXT NOT NULL,                 -- YYYY-MM-DD local date
  amount_minor INTEGER NOT NULL,              -- expenses negative, income positive
  currency     TEXT NOT NULL,
  category_id  TEXT NOT NULL REFERENCES categories(id),
  payee        TEXT,
  note         TEXT,
  linked_ref   TEXT UNIQUE,                   -- e.g. gifts:<ideaId>; makes recordExpense idempotent
  created_at   TEXT NOT NULL,
  deleted_at   TEXT
);
CREATE INDEX idx_tx_date ON transactions(date);

CREATE TABLE recurring_bills (
  id           TEXT PRIMARY KEY,
  payee        TEXT NOT NULL,
  amount_minor INTEGER NOT NULL,              -- positive amount owed
  currency     TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('bill', 'subscription')),
  day_of_month INTEGER NOT NULL CHECK (day_of_month BETWEEN 1 AND 31),
  start_date   TEXT NOT NULL,
  category_id  TEXT NOT NULL REFERENCES categories(id),
  autopay      INTEGER NOT NULL DEFAULT 0,
  active       INTEGER NOT NULL DEFAULT 1,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

CREATE TABLE savings_goals (
  id             TEXT PRIMARY KEY,
  name           TEXT NOT NULL,
  target_minor   INTEGER NOT NULL,
  currency       TEXT NOT NULL,
  start_month    TEXT NOT NULL,               -- YYYY-MM of first deposit
  target_month   TEXT NOT NULL,               -- YYYY-MM of last deposit / deadline
  start_minor    INTEGER NOT NULL DEFAULT 0,  -- balance already saved before start_month
  monthly_return TEXT NOT NULL DEFAULT '0',   -- decimal string, e.g. '0.0075'
  deposit_day    INTEGER NOT NULL DEFAULT 5 CHECK (deposit_day BETWEEN 1 AND 31),
  where_kept     TEXT,
  status         TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'reached', 'paused')),
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);

CREATE TABLE goal_contributions (
  id           TEXT PRIMARY KEY,
  goal_id      TEXT NOT NULL REFERENCES savings_goals(id) ON DELETE CASCADE,
  month        TEXT NOT NULL,                 -- YYYY-MM
  amount_minor INTEGER NOT NULL,              -- 0 = skipped month
  created_at   TEXT NOT NULL,
  UNIQUE (goal_id, month)
);

-- ---------- vault ----------
-- Only non-sensitive metadata is plain. File bytes live in R2 as ciphertext;
-- sensitive fields (number, notes, file name, mime) are one encrypted JSON blob.
CREATE TABLE vault_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE vault_docs (
  id              TEXT PRIMARY KEY,
  type            TEXT NOT NULL,
  owner_person_id TEXT REFERENCES people(id) ON DELETE SET NULL,
  expiry_date     TEXT,
  lead_days       INTEGER,
  enc_meta        TEXT NOT NULL,              -- base64 AES-GCM ciphertext of sensitive JSON
  enc_meta_iv     TEXT NOT NULL,
  wrapped_key     TEXT NOT NULL,              -- per-document data key, wrapped by the master key
  wrapped_key_iv  TEXT NOT NULL,
  file_iv         TEXT,
  file_bytes      INTEGER,
  key_version     INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

-- ---------- reminders ----------
CREATE TABLE reminders (
  id         TEXT PRIMARY KEY,
  title      TEXT NOT NULL,
  all_day    INTEGER NOT NULL DEFAULT 1,
  date       TEXT NOT NULL,
  time       TEXT,
  rrule      TEXT,
  alerts     TEXT NOT NULL DEFAULT '[]',      -- JSON array of minutes before
  notes      TEXT,
  status     TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'done')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- ---------- gifts ----------
CREATE TABLE occasions (
  id         TEXT PRIMARY KEY,
  person_id  TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  type       TEXT NOT NULL CHECK (type IN ('birthday', 'anniversary', 'holiday', 'custom')),
  label      TEXT,
  month      INTEGER NOT NULL CHECK (month BETWEEN 1 AND 12),
  day        INTEGER NOT NULL CHECK (day BETWEEN 1 AND 31),
  year       INTEGER,
  lead_days  INTEGER NOT NULL DEFAULT 14,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE gift_ideas (
  id                TEXT PRIMARY KEY,
  person_id         TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  occasion_id       TEXT REFERENCES occasions(id) ON DELETE SET NULL,
  text              TEXT NOT NULL,
  link              TEXT,
  est_minor         INTEGER,
  currency          TEXT,
  status            TEXT NOT NULL DEFAULT 'idea' CHECK (status IN ('idea', 'bought', 'given')),
  bought_at         TEXT,
  given_at          TEXT,
  expense_tx_id     TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);

-- ---------- calendar ----------
CREATE TABLE feed_tokens (
  id         TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  revoked_at TEXT
);
