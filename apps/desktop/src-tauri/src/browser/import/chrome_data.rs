//! Reading saved passwords and history from a Chrome profile.
//!
//! Same approach as cookies (`chrome.rs`): read a private, consistent copy
//! (`db_copy`). A profile without the file imports nothing. Each read can
//! start after a mark (Chrome time: microseconds since 1601-01-01 UTC), so a
//! sync reads only what changed.

use std::path::Path;

use rusqlite::Connection;

use super::db_copy::DbCopy;
use crate::browser::history::queries::{HistoryEntry, MAX_ROWS, RETENTION_MS};

/// Milliseconds between 1601-01-01 (Chrome's epoch) and 1970-01-01.
const CHROME_EPOCH_OFFSET_MS: i64 = 11_644_473_600_000;

/// Rows changed after a mark, and the latest change among them: where the
/// next read may start. `None` when nothing changed.
pub struct Changed<T> {
    pub rows: Vec<T>,
    pub newest: Option<i64>,
}

/// Nothing changed; by hand, as a derive would needlessly ask `T: Default`.
impl<T> Default for Changed<T> {
    fn default() -> Self {
        Self {
            rows: Vec::new(),
            newest: None,
        }
    }
}

/// One saved login, password still encrypted.
pub struct RawLogin {
    pub origin_url: String,
    pub username: String,
    pub encrypted_password: Vec<u8>,
}

/// Saved logins created after `since`, excluding "never save" entries and
/// empty passwords. Exec keeps its own copy of a login it already has, so a
/// login only ever needs reading once.
pub fn read_logins(profile_dir: &Path, since: Option<i64>) -> Result<Changed<RawLogin>, String> {
    read_optional(&profile_dir.join("Login Data"), |connection| {
        let mut statement = connection.prepare(
            "SELECT origin_url, username_value, password_value, date_created FROM logins
             WHERE blacklisted_by_user = 0 AND length(password_value) > 0 AND date_created > ?1",
        )?;
        let rows = statement.query_map([since.unwrap_or(i64::MIN)], |row| {
            Ok((
                row.get(3)?,
                RawLogin {
                    origin_url: row.get(0)?,
                    username: row.get(1)?,
                    encrypted_password: row.get(2)?,
                },
            ))
        })?;
        Ok(changed(rows.flatten()))
    })
}

/// History visited after `since` and within the retention window, newest
/// first, at most the row cap. A revisit moves an address's visit time, so
/// its new visit count is read again.
pub fn read_history(
    profile_dir: &Path,
    now_ms: i64,
    since: Option<i64>,
) -> Result<Changed<HistoryEntry>, String> {
    let oldest_chrome_us = (now_ms - RETENTION_MS + CHROME_EPOCH_OFFSET_MS) * 1000;
    let after = since.map_or(oldest_chrome_us - 1, |since| {
        since.max(oldest_chrome_us - 1)
    });
    read_optional(&profile_dir.join("History"), |connection| {
        let mut statement = connection.prepare(
            "SELECT url, title, visit_count, last_visit_time FROM urls
             WHERE hidden = 0 AND last_visit_time > ?1
             ORDER BY last_visit_time DESC LIMIT ?2",
        )?;
        let rows = statement.query_map(rusqlite::params![after, MAX_ROWS], |row| {
            let visited: i64 = row.get(3)?;
            Ok((
                visited,
                HistoryEntry {
                    url: row.get(0)?,
                    title: row.get(1)?,
                    visit_count: row.get(2)?,
                    last_visit_ms: visited / 1000 - CHROME_EPOCH_OFFSET_MS,
                },
            ))
        })?;
        Ok(changed(rows.flatten()))
    })
}

fn changed<T>(rows: impl Iterator<Item = (i64, T)>) -> Changed<T> {
    let mut newest = None;
    let rows = rows
        .map(|(at, row)| {
            newest = newest.max(Some(at));
            row
        })
        .collect();
    Changed { rows, newest }
}

fn read_optional<T: Default>(
    database: &Path,
    read: impl FnOnce(&Connection) -> rusqlite::Result<T>,
) -> Result<T, String> {
    if !database.is_file() {
        return Ok(T::default());
    }
    let copy = DbCopy::open(database)?;
    read(copy.connection()).map_err(|_| "Could not read the browser profile.".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_profile(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("exec-chrome-{name}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn reads_saveable_logins_only() {
        let dir = temp_profile("logins");
        let connection = Connection::open(dir.join("Login Data")).unwrap();
        connection
            .execute_batch(
                "CREATE TABLE logins (origin_url TEXT, username_value TEXT, password_value BLOB, blacklisted_by_user INTEGER, date_created INTEGER);
                 INSERT INTO logins VALUES ('https://a.com/login', 'me', X'763130', 0, 10);
                 INSERT INTO logins VALUES ('https://b.com/login', 'me', X'763130', 0, 20);
                 INSERT INTO logins VALUES ('https://never.com/', '', X'', 1, 30);
                 INSERT INTO logins VALUES ('https://empty.com/', 'me', X'', 0, 40);",
            )
            .unwrap();
        drop(connection);

        let logins = read_logins(&dir, None).unwrap();
        let later = read_logins(&dir, Some(10)).unwrap();

        assert_eq!(
            logins
                .rows
                .iter()
                .map(|l| (l.origin_url.as_str(), l.username.as_str()))
                .collect::<Vec<_>>(),
            [("https://a.com/login", "me"), ("https://b.com/login", "me")]
        );
        assert_eq!(logins.newest, Some(20), "skipped rows never move the mark");
        assert_eq!(later.rows.len(), 1);
        assert_eq!(later.rows[0].origin_url, "https://b.com/login");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn reads_recent_visible_history_in_unix_time() {
        let dir = temp_profile("history");
        let now_ms = 1_800_000_000_000;
        let to_chrome = |ms: i64| (ms + CHROME_EPOCH_OFFSET_MS) * 1000;
        let connection = Connection::open(dir.join("History")).unwrap();
        connection
            .execute_batch("CREATE TABLE urls (url TEXT, title TEXT, visit_count INTEGER, last_visit_time INTEGER, hidden INTEGER);")
            .unwrap();
        for (url, at, hidden) in [
            ("https://recent.com/", to_chrome(now_ms - 1000), 0),
            ("https://hidden.com/", to_chrome(now_ms - 1000), 1),
            (
                "https://old.com/",
                to_chrome(now_ms - RETENTION_MS - 1000),
                0,
            ),
        ] {
            connection
                .execute(
                    "INSERT INTO urls VALUES (?1, 'T', 3, ?2, ?3)",
                    rusqlite::params![url, at, hidden],
                )
                .unwrap();
        }
        drop(connection);

        let history = read_history(&dir, now_ms, None).unwrap();
        let since_then = read_history(&dir, now_ms, Some(to_chrome(now_ms - 1000))).unwrap();

        assert_eq!(history.rows.len(), 1);
        assert_eq!(history.rows[0].url, "https://recent.com/");
        assert_eq!(history.rows[0].last_visit_ms, now_ms - 1000);
        assert_eq!(history.newest, Some(to_chrome(now_ms - 1000)));
        assert!(since_then.rows.is_empty() && since_then.newest.is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_profile_without_the_files_imports_nothing() {
        let dir = temp_profile("empty");
        assert!(read_logins(&dir, None).unwrap().rows.is_empty());
        assert!(read_history(&dir, 0, None).unwrap().rows.is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
