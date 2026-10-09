-- Disposable scoped search corpus. Never read note content from this table.
CREATE VIRTUAL TABLE IF NOT EXISTS memory_note_search USING fts5(
    path UNINDEXED,
    fingerprint UNINDEXED,
    memory_id UNINDEXED,
    title,
    labels,
    applies_when,
    refs,
    body,
    tokenize = 'unicode61 remove_diacritics 0 tokenchars ''_-'''
);
