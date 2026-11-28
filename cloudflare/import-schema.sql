-- Preview tokens are session-bound, single-use, and expire after 15 minutes.
CREATE TABLE IF NOT EXISTS import_previews (
  token_hash TEXT PRIMARY KEY,
  session_id TEXT NOT NULL UNIQUE,
  base_version TEXT NOT NULL,
  revision TEXT,
  expires_at INTEGER NOT NULL,
  payload TEXT NOT NULL CHECK (length(CAST(payload AS BLOB)) <= 1500000),
  consumed INTEGER NOT NULL DEFAULT 0 CHECK (consumed IN (0,1))
);
CREATE INDEX IF NOT EXISTS import_previews_expiry ON import_previews(expires_at);
