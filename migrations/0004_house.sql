-- House v2: remember the last attempt to fetch BCB rates so outages never cause request storms.
CREATE TABLE rate_attempts (
  id           TEXT PRIMARY KEY CHECK (id = 'main'),
  attempted_at TEXT NOT NULL,
  ok           INTEGER NOT NULL DEFAULT 0
);
