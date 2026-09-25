//! How far each profile has synced each kind of data from its Chrome profile.
//!
//! ```text
//!   (profile, Chrome folder, kind) ─▶ mark: the latest Chrome change time read
//!   next sync reads rows changed after  mark - OVERLAP
//! ```
//!
//! Marks are Chrome's own time stamps (microseconds since 1601-01-01 UTC), so
//! the clocks of the two browsers never meet. Chrome saves a change to disk a
//! little after stamping it, so each read starts `OVERLAP` before the mark: a
//! change saved late is still read. Rows read twice merge to the same result.
//! A mark only moves forward, and only once its rows are safely stored.

use rusqlite::{params, Connection, OptionalExtension};

/// Read again before each mark; far longer than Chrome takes to save.
const OVERLAP_US: i64 = 15 * 60 * 1_000_000;

pub(crate) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS sync_marks (
    profile_id    TEXT NOT NULL,
    chrome_folder TEXT NOT NULL,
    kind          TEXT NOT NULL,
    mark          INTEGER NOT NULL,
    PRIMARY KEY (profile_id, chrome_folder, kind)
);
";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SyncKind {
    History,
    Cookies,
    Passwords,
}

pub(crate) const ALL_KINDS: [SyncKind; 3] =
    [SyncKind::History, SyncKind::Cookies, SyncKind::Passwords];

impl SyncKind {
    fn key(self) -> &'static str {
        match self {
            Self::History => "history",
            Self::Cookies => "cookies",
            Self::Passwords => "passwords",
        }
    }
}

/// Where the next read of `kind` starts, or `None` to read everything.
pub(crate) fn read_after(
    connection: &Connection,
    profile_id: &str,
    chrome_folder: &str,
    kind: SyncKind,
) -> rusqlite::Result<Option<i64>> {
    let mark: Option<i64> = connection
        .query_row(
            "SELECT mark FROM sync_marks WHERE profile_id = ?1 AND chrome_folder = ?2 AND kind = ?3",
            params![profile_id, chrome_folder, kind.key()],
            |row| row.get(0),
        )
        .optional()?;
    Ok(mark.map(|mark| mark.saturating_sub(OVERLAP_US)))
}

/// Record that `kind` is stored up to `mark`. Never moves a mark back.
pub(crate) fn advance(
    connection: &Connection,
    profile_id: &str,
    chrome_folder: &str,
    kind: SyncKind,
    mark: i64,
) -> rusqlite::Result<()> {
    connection.execute(
        "INSERT INTO sync_marks (profile_id, chrome_folder, kind, mark) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (profile_id, chrome_folder, kind) DO UPDATE SET mark = MAX(mark, excluded.mark)",
        params![profile_id, chrome_folder, kind.key(), mark],
    )?;
    Ok(())
}

/// Forget the marks of `kinds`, so the next sync reads them in full: their
/// data was cleared, or the profile is gone (every kind).
pub(crate) fn forget(
    connection: &Connection,
    profile_id: &str,
    kinds: &[SyncKind],
) -> rusqlite::Result<()> {
    for kind in kinds {
        connection.execute(
            "DELETE FROM sync_marks WHERE profile_id = ?1 AND kind = ?2",
            params![profile_id, kind.key()],
        )?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn connection() -> Connection {
        let connection = Connection::open_in_memory().unwrap();
        connection.execute_batch(SCHEMA).unwrap();
        connection
    }

    #[test]
    fn a_read_starts_a_little_before_the_mark_which_only_moves_forward() {
        let c = connection();
        assert_eq!(
            read_after(&c, "p", "Profile 1", SyncKind::History).unwrap(),
            None
        );

        advance(&c, "p", "Profile 1", SyncKind::History, OVERLAP_US * 4).unwrap();
        advance(&c, "p", "Profile 1", SyncKind::History, OVERLAP_US).unwrap();

        assert_eq!(
            read_after(&c, "p", "Profile 1", SyncKind::History).unwrap(),
            Some(OVERLAP_US * 3)
        );
        assert_eq!(
            read_after(&c, "p", "Profile 1", SyncKind::Cookies).unwrap(),
            None
        );
        assert_eq!(
            read_after(&c, "p", "Profile 2", SyncKind::History).unwrap(),
            None
        );
    }

    #[test]
    fn forgetting_a_kind_reads_it_in_full_again() {
        let c = connection();
        for kind in ALL_KINDS {
            advance(&c, "p", "Profile 1", kind, 5).unwrap();
        }
        advance(&c, "other", "Profile 1", SyncKind::History, 5).unwrap();

        forget(&c, "p", &[SyncKind::History, SyncKind::Cookies]).unwrap();

        assert_eq!(
            read_after(&c, "p", "Profile 1", SyncKind::History).unwrap(),
            None
        );
        assert_eq!(
            read_after(&c, "p", "Profile 1", SyncKind::Cookies).unwrap(),
            None
        );
        assert!(read_after(&c, "p", "Profile 1", SyncKind::Passwords)
            .unwrap()
            .is_some());
        assert!(read_after(&c, "other", "Profile 1", SyncKind::History)
            .unwrap()
            .is_some());
    }
}
