-- One row per conversation. Messages are stored as JSON so an exchange costs a
-- single row write, which is the number D1's daily limit counts.
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  system_prompt TEXT NOT NULL DEFAULT '',
  provider TEXT,
  model TEXT NOT NULL DEFAULT '',
  reasoning_effort TEXT,
  messages TEXT NOT NULL DEFAULT '[]',
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  response_tokens INTEGER NOT NULL DEFAULT 0,
  cost REAL NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0,
  -- '' is the owner's legacy/admin rows; a profile id is a PIN-scoped person.
  owner_id TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_conversations_updated_at ON conversations(updated_at);
CREATE INDEX IF NOT EXISTS idx_conversations_owner ON conversations(owner_id, updated_at);

-- Small key/value table for maintenance state (last cleanup time).
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Which conversation owns each R2 object. `conversation_id` stays NULL until a
-- chat actually stores the image, so a failed upload can be cleaned up as an
-- orphan instead of living in the bucket forever.
CREATE TABLE IF NOT EXISTS media (
  key TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  conversation_id TEXT,
  owner_id TEXT NOT NULL DEFAULT ''
);

-- Explicit, user-approved memories. Short summaries, never whole transcripts.
CREATE TABLE IF NOT EXISTS memories (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '',
  source_conversation_id TEXT,
  pinned INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  owner_id TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_memories_updated_at ON memories(updated_at);
CREATE INDEX IF NOT EXISTS idx_memories_owner ON memories(owner_id, updated_at);

-- A PIN identifies a person without a name. pin_hash is a keyed HMAC, not a
-- plain digest, so a stolen database cannot be ground through 10,000 PINs.
CREATE TABLE IF NOT EXISTS profiles (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL DEFAULT '',
  pin_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL DEFAULT 0
);

-- One row per turn: the log and the idempotency key. `id` is the request id the
-- client sends, so a retry after a dropped connection finds the finished row
-- and replays the answer instead of running the whole turn again.
CREATE TABLE IF NOT EXISTS turn_log (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'running',
  provider TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  rounds INTEGER NOT NULL DEFAULT 0,
  tool_calls INTEGER NOT NULL DEFAULT 0,
  fallback INTEGER NOT NULL DEFAULT 0,
  error TEXT NOT NULL DEFAULT '',
  first_token_ms INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  started_at INTEGER NOT NULL DEFAULT 0,
  ended_at INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_turn_log_started_at ON turn_log(started_at);
