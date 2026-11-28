-- Isolated catalogue tables. D1 executes each batch in a single transaction.
CREATE TABLE IF NOT EXISTS catalog_parts (
  snapshot_id TEXT NOT NULL,
  part_index INTEGER NOT NULL CHECK (part_index >= 0),
  payload TEXT NOT NULL CHECK (length(CAST(payload AS BLOB)) <= 1000000),
  PRIMARY KEY (snapshot_id, part_index)
);
CREATE TABLE IF NOT EXISTS catalog_versions (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  mode TEXT NOT NULL CHECK (mode IN ('high', 'conventional')),
  created_at TEXT NOT NULL,
  label TEXT NOT NULL,
  snapshot_id TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS catalog_history ON catalog_versions(mode, seq DESC);
CREATE TABLE IF NOT EXISTS catalog_active (
  mode TEXT PRIMARY KEY CHECK (mode IN ('high', 'conventional')),
  current_id TEXT NOT NULL REFERENCES catalog_versions(id),
  draft_snapshot_id TEXT,
  draft_revision TEXT,
  CHECK ((draft_snapshot_id IS NULL) = (draft_revision IS NULL))
);
-- An unsuccessful compare-and-swap aborts its whole D1 batch via this guard.
CREATE TABLE IF NOT EXISTS catalog_cas_guard (
  value INTEGER NOT NULL CONSTRAINT catalog_revision_guard CHECK (value = 1)
);
