use super::super::{db_error, Store};
use super::StoreHealth;

impl Store {
    /// Check SQLite integrity and verify that the external-content FTS index
    /// has exactly the same document count as its source view.
    pub fn health_check(&self) -> Result<StoreHealth, String> {
        let connection = self.lock_connection()?;
        let quick_checks = connection
            .prepare("PRAGMA quick_check")
            .map_err(db_error)?
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        connection
            .execute(
                "INSERT INTO conversation_search_fts(conversation_search_fts) VALUES('integrity-check')",
                [],
            )
            .map_err(db_error)?;
        let schema_version = connection
            .query_row(
                "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
                [],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        let foreign_key_violations = connection
            .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get(0)
            })
            .map_err(db_error)?;
        let searchable_items = connection
            .query_row(
                "SELECT COUNT(*) FROM conversation_search_source",
                [],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        // An external-content FTS table reads rows from its source view when
        // counted directly.  Its docsize shadow table is the authoritative
        // count of documents that are actually indexed.
        let indexed_items = connection
            .query_row(
                "SELECT COUNT(*) FROM conversation_search_fts_docsize",
                [],
                |row| row.get(0),
            )
            .map_err(db_error)?;

        Ok(StoreHealth {
            schema_version,
            quick_check_ok: quick_checks.len() == 1 && quick_checks[0] == "ok",
            foreign_key_violations,
            searchable_items,
            indexed_items,
        })
    }

    /// Rebuild FTS from canonical, currently visible ledger rows.
    ///
    /// It is safe to run after a crash or an interrupted development build.
    /// The index contains no information that is absent from SQLite's
    /// canonical `conversation_items` table.
    pub fn rebuild_search_index(&self) -> Result<(), String> {
        let connection = self.lock_connection()?;
        connection
            .execute(
                "INSERT INTO conversation_search_fts(conversation_search_fts) VALUES('rebuild')",
                [],
            )
            .map_err(db_error)?;
        Ok(())
    }
}
