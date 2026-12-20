-- Flavor Architect accounts and cloud saves (D1 database "flavor-architect").
-- The Worker also runs these statements with IF NOT EXISTS on first use,
-- so nobody has to apply them by hand.
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  pro_until TEXT,            -- ISO time Pro runs until; set by billing (Zylvie) later
  pro_source TEXT            -- e.g. "zylvie", "grant"
);
CREATE TABLE IF NOT EXISTS login_codes (
  email TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  sent_at INTEGER NOT NULL,
  window_start INTEGER NOT NULL,
  window_count INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS builds (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  data TEXT NOT NULL,        -- the bench's serialized build (same shape as share links)
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS builds_user ON builds(user_id, updated_at);
CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY,       -- Zylvie/Stripe subscription id
  email TEXT NOT NULL,       -- buyer email; matched to users.email
  product_id TEXT,
  status TEXT NOT NULL,      -- Stripe status: active, trialing, past_due, canceled, unpaid, ...
  interval TEXT,
  cancel_at TEXT,            -- when a cancelled subscription ends
  canceled_at TEXT,
  created_at TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS subscriptions_email ON subscriptions(email);
