CREATE TABLE takes(
    owner TEXT NOT NULL,
    id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('voice', 'dictation')),
    text TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    app_name TEXT,
    PRIMARY KEY(owner, id)
) STRICT, WITHOUT ROWID;

CREATE INDEX takes_account_date ON takes(owner, created_at DESC, id DESC);
