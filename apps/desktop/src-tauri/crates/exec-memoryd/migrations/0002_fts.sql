-- 0002_fts.sql
CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
  memory_id UNINDEXED,
  title,
  body,
  search_tokens,
  tokenize = 'unicode61'
);

CREATE VIRTUAL TABLE IF NOT EXISTS trajectory_fts USING fts5(
  trajectory_id UNINDEXED,
  event_id UNINDEXED,
  title,
  content_text,
  tokenize = 'unicode61'
);
