//! Triggers that keep the external-content index in step with `trajectory_events`.
//!
//! An external-content FTS5 table never reads its content on its own. Every change needs the exact
//! old text removed with a `'delete'` command and the new text added, so each trigger below does
//! both from the row itself. Titles and text are computed exactly as `trajectory_search_source`
//! computes them, so the index can never disagree with what a rebuild would read.

use rusqlite::Connection;

const TITLE_OLD: &str = "COALESCE(OLD.tool_name, OLD.event_kind)";
const TEXT_OLD: &str = "COALESCE(OLD.content_redacted, '')";
const TITLE_NEW: &str = "COALESCE(NEW.tool_name, NEW.event_kind)";
const TEXT_NEW: &str = "COALESCE(NEW.content_redacted, '')";

const NAMES: [&str; 4] = [
    "trajectory_search_ai",
    "trajectory_search_bd",
    "trajectory_search_bu",
    "trajectory_search_au",
];

fn remove_old_entry() -> String {
    format!(
        "INSERT INTO trajectory_search(trajectory_search, rowid, title, content_text)
           SELECT 'delete', seq, {TITLE_OLD}, {TEXT_OLD}
           FROM trajectory_search_map WHERE event_id = OLD.id;"
    )
}

fn add_new_entry() -> String {
    format!(
        "INSERT INTO trajectory_search(rowid, title, content_text)
           SELECT seq, {TITLE_NEW}, {TEXT_NEW}
           FROM trajectory_search_map
           WHERE event_id = NEW.id AND NEW.content_redacted IS NOT NULL;"
    )
}

/// Creates every trigger. Safe to call repeatedly; replaces older trigger SQL cleanly.
pub(super) fn install(conn: &Connection) -> rusqlite::Result<()> {
    remove(conn)?;
    let remove = remove_old_entry();
    let add = add_new_entry();
    conn.execute_batch(&format!(
        "CREATE TRIGGER IF NOT EXISTS trajectory_search_ai AFTER INSERT ON trajectory_events
         WHEN NEW.content_redacted IS NOT NULL
         BEGIN
           INSERT INTO trajectory_search_map(event_id) VALUES (NEW.id);
           {add}
         END;
         CREATE TRIGGER IF NOT EXISTS trajectory_search_bd BEFORE DELETE ON trajectory_events
         WHEN EXISTS (SELECT 1 FROM trajectory_search_map WHERE event_id = OLD.id)
         BEGIN
           {remove}
           DELETE FROM trajectory_search_map WHERE event_id = OLD.id;
         END;
         CREATE TRIGGER IF NOT EXISTS trajectory_search_bu
           BEFORE UPDATE OF id, content_redacted, tool_name, event_kind ON trajectory_events
         BEGIN
           {remove}
         END;
         CREATE TRIGGER IF NOT EXISTS trajectory_search_au
           AFTER UPDATE OF id, content_redacted, tool_name, event_kind ON trajectory_events
         BEGIN
           DELETE FROM trajectory_search_map
             WHERE event_id = OLD.id AND (NEW.content_redacted IS NULL OR OLD.id != NEW.id);
           INSERT INTO trajectory_search_map(event_id)
             SELECT NEW.id WHERE NEW.content_redacted IS NOT NULL
               AND NOT EXISTS (SELECT 1 FROM trajectory_search_map WHERE event_id = NEW.id);
           {add}
         END;"
    ))
}

/// Drops every trigger. Safe to call repeatedly.
pub(super) fn remove(conn: &Connection) -> rusqlite::Result<()> {
    for name in NAMES {
        conn.execute_batch(&format!("DROP TRIGGER IF EXISTS {name};"))?;
    }
    Ok(())
}

pub(super) fn installed(conn: &Connection) -> rusqlite::Result<usize> {
    let marks = vec!["?"; NAMES.len()].join(",");
    conn.query_row(
        &format!("SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger' AND name IN ({marks})"),
        rusqlite::params_from_iter(NAMES),
        |row| row.get::<_, i64>(0),
    )
    .map(|count| count as usize)
}
