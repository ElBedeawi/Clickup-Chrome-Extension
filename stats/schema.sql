-- One row per payload: one browser's feature counts for one day (see stats/worker.js).
CREATE TABLE IF NOT EXISTS days (
  id       INTEGER PRIMARY KEY,
  day      TEXT NOT NULL,     -- the sender's local day, YYYY-MM-DD
  browser  TEXT NOT NULL,     -- chrome | firefox
  ext      TEXT NOT NULL,     -- extension version
  age      TEXT NOT NULL,     -- days since install, bucketed
  counts   TEXT NOT NULL,     -- JSON object { event: count }
  received TEXT NOT NULL      -- the UTC day it arrived (no time, no IP)
);
CREATE INDEX IF NOT EXISTS days_day ON days (day);
