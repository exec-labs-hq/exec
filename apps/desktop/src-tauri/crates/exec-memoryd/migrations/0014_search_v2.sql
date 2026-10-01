-- 0014_search_v2.sql
-- Project display metadata and a stemmed FTS index for precision-first search.

CREATE TABLE IF NOT EXISTS memory_projects(
  project_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  last_seen_at INTEGER NOT NULL
);

DROP TABLE IF EXISTS memory_fts_vocab;
DROP TABLE IF EXISTS memory_fts;

CREATE VIRTUAL TABLE memory_fts USING fts5(
  memory_id UNINDEXED,
  title,
  body,
  search_tokens,
  tokenize = 'porter unicode61'
);

CREATE VIRTUAL TABLE memory_fts_vocab USING fts5vocab(memory_fts, 'row');

INSERT INTO memory_fts(memory_id, title, body, search_tokens)
  SELECT id,
         title,
         body,
         TRIM(COALESCE(labels, '') || ' ' || COALESCE(applies_when, '') || ' ' || COALESCE(refs_json, ''))
  FROM memories
  WHERE status IN ('active', 'archived');
