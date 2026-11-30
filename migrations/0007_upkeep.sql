-- Upkeep hubs (home, car, health) + renewals. Money columns are integer minor units.

CREATE TABLE upkeep_assets (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('home', 'vehicle')),
  name        TEXT NOT NULL,
  plate       TEXT,
  model       TEXT,
  year        INTEGER,
  odometer_km INTEGER CHECK (odometer_km IS NULL OR odometer_km >= 0),
  odometer_on TEXT,
  archived_at TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE TABLE upkeep_items (
  id              TEXT PRIMARY KEY,
  area            TEXT NOT NULL CHECK (area IN ('home', 'car', 'health', 'other')),
  asset_id        TEXT REFERENCES upkeep_assets(id) ON DELETE CASCADE,
  person_id       TEXT REFERENCES people(id) ON DELETE CASCADE,   -- NULL = me
  title           TEXT NOT NULL,
  template_key    TEXT,
  health_kind     TEXT CHECK (health_kind IS NULL OR health_kind IN ('appointment', 'checkup', 'vaccine', 'prescription', 'exam', 'other')),
  is_renewal      INTEGER NOT NULL DEFAULT 0 CHECK (is_renewal IN (0, 1)),
  schedule        TEXT NOT NULL CHECK (schedule IN ('after_done', 'fixed', 'once')),
  interval_months INTEGER,
  interval_km     INTEGER,
  fixed_rrule     TEXT,
  next_due_date   TEXT,
  next_due_km     INTEGER,
  lead_days       INTEGER NOT NULL DEFAULT 14,
  show_details    INTEGER NOT NULL DEFAULT 0 CHECK (show_details IN (0, 1)),
  notes           TEXT,
  archived_at     TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE INDEX idx_upkeep_items_area ON upkeep_items(area);

CREATE TABLE upkeep_log (
  id          TEXT PRIMARY KEY,
  item_id     TEXT NOT NULL REFERENCES upkeep_items(id) ON DELETE CASCADE,
  done_on     TEXT NOT NULL,
  odometer_km INTEGER,
  cost_minor  INTEGER CHECK (cost_minor IS NULL OR cost_minor >= 0),
  currency    TEXT,
  notes       TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX idx_upkeep_log_item ON upkeep_log(item_id, done_on);
