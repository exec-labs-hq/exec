//! History reads and writes. Pure SQL over one connection, so every rule here
//! is unit-tested against an in-memory store.
//!
//! One row per address, keyed by URL, holding its latest title, visit count,
//! and last visit. That is all the history page, search, and address-bar
//! suggestions need, and it keeps the table bounded by distinct sites rather
//! than by every page view.

use rusqlite::{params, Connection};
use serde::Serialize;

/// Visits older than this are removed.
pub(crate) const RETENTION_MS: i64 = 90 * 24 * 60 * 60 * 1000;
/// Hard cap on stored addresses, whatever their age.
pub(crate) const MAX_ROWS: i64 = 50_000;
/// Largest page the history list returns in one call.
pub(crate) const MAX_PAGE: i64 = 200;
/// Address-bar suggestions shown at most.
pub(crate) const MAX_SUGGESTIONS: i64 = 6;

/// One page load to record.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Visit {
    pub url: String,
    pub title: String,
    pub at_ms: i64,
}

/// One history row, shaped for the UI.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub url: String,
    pub title: String,
    pub visit_count: i64,
    pub last_visit_ms: i64,
}

/// Record a batch of visits in one transaction.
pub(crate) fn record_visits(connection: &mut Connection, visits: &[Visit]) -> rusqlite::Result<()> {
    let transaction = connection.transaction()?;
    {
        let mut upsert = transaction.prepare_cached(
            "INSERT INTO history (url, title, visit_count, last_visit_ms) VALUES (?1, ?2, 1, ?3)
             ON CONFLICT (url) DO UPDATE SET
                 title = CASE WHEN excluded.title <> '' THEN excluded.title ELSE history.title END,
                 visit_count = history.visit_count + 1,
                 last_visit_ms = MAX(history.last_visit_ms, excluded.last_visit_ms)",
        )?;
        for visit in visits {
            upsert.execute(params![visit.url, visit.title, visit.at_ms])?;
        }
    }
    transaction.commit()
}

/// Merge imported rows, keeping the larger count and the later visit.
/// Returns how many rows it added or changed.
pub(crate) fn merge_entries(
    connection: &mut Connection,
    entries: &[HistoryEntry],
) -> rusqlite::Result<usize> {
    let transaction = connection.transaction()?;
    let mut merged = 0;
    {
        let mut upsert = transaction.prepare_cached(
            "INSERT INTO history (url, title, visit_count, last_visit_ms) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT (url) DO UPDATE SET
                 title = CASE WHEN history.title = '' THEN excluded.title ELSE history.title END,
                 visit_count = MAX(history.visit_count, excluded.visit_count),
                 last_visit_ms = MAX(history.last_visit_ms, excluded.last_visit_ms)
             -- Only a real change is written and counted, so reading the same
             -- rows again (a sync's overlap) writes nothing and reports nothing.
             WHERE excluded.visit_count > history.visit_count
                OR excluded.last_visit_ms > history.last_visit_ms
                OR (history.title = '' AND excluded.title <> '')",
        )?;
        for entry in entries {
            merged += upsert.execute(params![
                entry.url,
                entry.title,
                entry.visit_count.max(1),
                entry.last_visit_ms
            ])?;
        }
    }
    transaction.commit()?;
    Ok(merged)
}

/// Drop rows past the retention window, then anything beyond the row cap.
pub(crate) fn prune(connection: &Connection, now_ms: i64) -> rusqlite::Result<()> {
    connection.execute(
        "DELETE FROM history WHERE last_visit_ms < ?1",
        params![now_ms - RETENTION_MS],
    )?;
    connection.execute(
        "DELETE FROM history WHERE url IN (
             SELECT url FROM history ORDER BY last_visit_ms DESC LIMIT -1 OFFSET ?1
         )",
        params![MAX_ROWS],
    )?;
    super::icons::expire(connection, now_ms)
}

/// Newest first, optionally filtered by text in the address or title, paged
/// by `before_ms` (the last row's time from the previous page).
pub(crate) fn list(
    connection: &Connection,
    query: &str,
    before_ms: Option<i64>,
    limit: i64,
) -> rusqlite::Result<Vec<HistoryEntry>> {
    let mut statement = connection.prepare_cached(
        "SELECT url, title, visit_count, last_visit_ms FROM history
         WHERE last_visit_ms < ?1 AND (?2 = '' OR url LIKE ?3 ESCAPE '\\' OR title LIKE ?3 ESCAPE '\\')
         ORDER BY last_visit_ms DESC LIMIT ?4",
    )?;
    let query = query.trim();
    let rows = statement.query_map(
        params![
            before_ms.unwrap_or(i64::MAX),
            query,
            contains_pattern(query),
            limit.clamp(1, MAX_PAGE)
        ],
        entry_from_row,
    )?;
    rows.collect()
}

/// Suggestions for text typed in the address bar. Sites whose host starts
/// with the text rank first, then the most visited, then the most recent.
pub(crate) fn suggest(connection: &Connection, text: &str) -> rusqlite::Result<Vec<HistoryEntry>> {
    let text = text.trim();
    if text.is_empty() {
        return Ok(Vec::new());
    }
    let mut statement = connection.prepare_cached(
        "SELECT url, title, visit_count, last_visit_ms FROM history
         WHERE url LIKE ?1 ESCAPE '\\' OR title LIKE ?1 ESCAPE '\\'
         ORDER BY
             CASE WHEN substr(url, instr(url, '://') + 3) LIKE ?2 ESCAPE '\\'
                    OR substr(url, instr(url, '://') + 3) LIKE 'www.' || ?2 ESCAPE '\\'
                  THEN 0 ELSE 1 END,
             visit_count DESC,
             last_visit_ms DESC
         LIMIT ?3",
    )?;
    let rows = statement.query_map(
        params![
            contains_pattern(text),
            format!("{}%", escape_like(text)),
            MAX_SUGGESTIONS
        ],
        entry_from_row,
    )?;
    rows.collect()
}

pub(crate) fn delete_url(connection: &Connection, url: &str) -> rusqlite::Result<()> {
    connection.execute("DELETE FROM history WHERE url = ?1", params![url])?;
    Ok(())
}

/// Remove all history, and the site icons shown with it.
pub(crate) fn clear(connection: &Connection) -> rusqlite::Result<()> {
    connection.execute("DELETE FROM history", [])?;
    super::icons::clear(connection)
}

fn entry_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<HistoryEntry> {
    Ok(HistoryEntry {
        url: row.get(0)?,
        title: row.get(1)?,
        visit_count: row.get(2)?,
        last_visit_ms: row.get(3)?,
    })
}

fn contains_pattern(text: &str) -> String {
    format!("%{}%", escape_like(text))
}

/// Typed text is matched literally, so `%` and `_` never act as wildcards.
fn escape_like(text: &str) -> String {
    let mut escaped = String::with_capacity(text.len());
    for character in text.chars() {
        if matches!(character, '%' | '_' | '\\') {
            escaped.push('\\');
        }
        escaped.push(character);
    }
    escaped
}

#[cfg(test)]
#[path = "queries_tests.rs"]
mod tests;
