-- v5 house hunting: flats for sale returned by the user's own "Search now" taps (Chaves na Mão), with price history,
-- the user's notes and visits. Search results never overwrite status / notes / condo_iptu_minor.
CREATE TABLE listings (
  id TEXT PRIMARY KEY,                       -- 'cnm:<external_id>'
  source TEXT NOT NULL CHECK (source IN ('chavesnamao')),
  external_id TEXT NOT NULL,
  url TEXT NOT NULL,
  title TEXT NOT NULL,
  property_type TEXT NOT NULL,
  price_minor INTEGER NOT NULL CHECK (price_minor > 0),
  area_m2 REAL NOT NULL CHECK (area_m2 > 0),
  bedrooms INTEGER,
  bathrooms INTEGER,
  parking INTEGER,
  city TEXT NOT NULL,
  state TEXT NOT NULL,
  neighbourhood TEXT NOT NULL,
  area_key TEXT NOT NULL CHECK (area_key IN ('guarulhos', 'north', 'east')),
  image_url TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'saved', 'hidden')),
  notes TEXT,
  condo_iptu_minor INTEGER CHECK (condo_iptu_minor IS NULL OR condo_iptu_minor >= 0),
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (source, external_id)
);
CREATE INDEX listings_seen ON listings(last_seen_at);

-- One row per price the listing was seen at (a new row only when the price changes).
CREATE TABLE listing_prices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  listing_id TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  seen_at TEXT NOT NULL,
  price_minor INTEGER NOT NULL
);
CREATE INDEX listing_prices_listing ON listing_prices(listing_id, id);

CREATE TABLE listing_visits (
  id TEXT PRIMARY KEY,
  listing_id TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  time TEXT NOT NULL,
  notes TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX listing_visits_date ON listing_visits(date);

-- The last area search of each neighbourhood: the "See all N on Chaves na Mão" link and total.
CREATE TABLE listing_neighbourhoods (
  neighbourhood_key TEXT PRIMARY KEY,
  neighbourhood TEXT NOT NULL,
  area_key TEXT NOT NULL CHECK (area_key IN ('guarulhos', 'north', 'east')),
  search_url TEXT,
  total_results INTEGER,
  searched_at TEXT NOT NULL
);
