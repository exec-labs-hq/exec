CREATE TABLE IF NOT EXISTS judgments(
  input_fingerprint TEXT PRIMARY KEY,
  rubric_id TEXT NOT NULL,
  rubric_hash TEXT NOT NULL,
  resolved_model TEXT NOT NULL,
  answer_json TEXT NOT NULL,
  cost_usd TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS judge_usage(
  day TEXT PRIMARY KEY,
  calls INTEGER NOT NULL DEFAULT 0,
  search_calls INTEGER NOT NULL DEFAULT 0,
  cost_usd TEXT NOT NULL DEFAULT '0'
);

CREATE TABLE IF NOT EXISTS writer_usage(
  day TEXT PRIMARY KEY,
  runs INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS memory_settings(
  id INTEGER PRIMARY KEY CHECK(id = 1),
  settings_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
