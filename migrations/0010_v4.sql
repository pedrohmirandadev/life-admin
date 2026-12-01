-- v4: pets are people (kind = 'pet', optional species) and "reviewed" marks for the weekly/monthly/yearly review.
-- upkeep_items.health_kind is deliberately unchanged: pet treatments use 'other' (rebuilding that table could
-- cascade-delete upkeep_log rows).

ALTER TABLE people ADD COLUMN kind TEXT NOT NULL DEFAULT 'person' CHECK (kind IN ('person','pet'));
ALTER TABLE people ADD COLUMN species TEXT;

CREATE TABLE review_marks (
  period      TEXT NOT NULL CHECK (period IN ('week','month','year')),
  key         TEXT NOT NULL,   -- week: Monday 'YYYY-MM-DD' · month: 'YYYY-MM' · year: 'YYYY'
  reviewed_at TEXT NOT NULL,
  PRIMARY KEY (period, key)
);
