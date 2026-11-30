-- Watchlist: films and series to watch, being watched and watched. tmdb_id is NULL for titles added by name
-- (SQLite treats NULLs as distinct, so manual titles never collide in the UNIQUE index).
CREATE TABLE watchlist (
  id TEXT PRIMARY KEY,
  tmdb_id INTEGER,
  media TEXT NOT NULL CHECK (media IN ('movie', 'tv')),
  title TEXT NOT NULL,
  original_title TEXT,
  year INTEGER,
  poster_path TEXT,
  genres_json TEXT NOT NULL DEFAULT '[]',
  providers_json TEXT NOT NULL DEFAULT '[]',
  providers_checked_on TEXT,
  status TEXT NOT NULL DEFAULT 'want' CHECK (status IN ('want', 'watching', 'watched', 'dropped')),
  rating INTEGER CHECK (rating IS NULL OR (rating BETWEEN 1 AND 5)),
  watched_on TEXT,
  progress TEXT,
  notes TEXT,
  added_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (tmdb_id, media)
);
CREATE INDEX watchlist_status ON watchlist(status, added_at);
