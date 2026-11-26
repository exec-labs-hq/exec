//! The built-in browser's own SQLite file.
//!
//! It holds browsing history (with its site icons) and the index of saved
//! passwords (site and username only; every password lives in the Keychain).
//! It is separate from the workspace store that `execd` owns because it
//! belongs to the browser, the same way WebKit's cookie store does: only this
//! process has the pages that produce it, and clearing browser data must never
//! reach anything else.
//!
//! One connection, behind one lock, used only from blocking worker threads and
//! the history writer thread. The main thread never touches it, so a slow disk
//! can never stall a WebKit callback or the UI.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use rusqlite::Connection;

/// Bump with a new step in `migrate` whenever the schema changes.
const SCHEMA_VERSION: i64 = 3;

const SCHEMA_V1: &str = "
CREATE TABLE IF NOT EXISTS history (
    url           TEXT PRIMARY KEY NOT NULL,
    title         TEXT NOT NULL DEFAULT '',
    visit_count   INTEGER NOT NULL DEFAULT 1,
    last_visit_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS history_by_last_visit ON history (last_visit_ms DESC);

CREATE TABLE IF NOT EXISTS logins (
    id           TEXT PRIMARY KEY NOT NULL,
    origin       TEXT NOT NULL,
    username     TEXT NOT NULL,
    created_ms   INTEGER NOT NULL,
    last_used_ms INTEGER NOT NULL,
    UNIQUE (origin, username)
);
";

/// Whose Chrome sign-ins the single-profile browser imported (at most one).
/// Superseded by the profile registry, which adopts it once (`legacy.rs`).
const SCHEMA_V2: &str = "
CREATE TABLE IF NOT EXISTS imported_profile (
    id          INTEGER PRIMARY KEY CHECK (id = 1),
    browser     TEXT NOT NULL,
    name        TEXT NOT NULL,
    email       TEXT,
    picture     TEXT,
    imported_ms INTEGER NOT NULL
);
";

pub(crate) struct BrowserStore {
    connection: Mutex<Connection>,
}

/// A file kind's schema steps. Profile data files use `migrate`; the profile
/// registry brings its own.
pub(crate) type Migrate = fn(&Connection) -> rusqlite::Result<()>;

impl BrowserStore {
    /// Open (or create) the store at `path`.
    ///
    /// A file SQLite cannot open or migrate is moved aside, never deleted, and
    /// a fresh one is created, so one bad file costs history rather than the
    /// browser. The moved file stays on disk for recovery.
    pub(crate) fn open(path: &Path) -> Result<Self, String> {
        Self::open_with(path, migrate)
    }

    /// Open (or create) a store with its own schema, with the same recovery.
    pub(crate) fn open_with(path: &Path, migrate: Migrate) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        match Self::open_at(path, migrate) {
            Ok(store) => Ok(store),
            Err(_first) => {
                tracing::warn!(target: "browser", "browser data file is unreadable; starting fresh");
                let _ = std::fs::rename(path, set_aside_path(path));
                for suffix in ["-wal", "-shm"] {
                    let _ = std::fs::remove_file(with_suffix(path, suffix));
                }
                Self::open_at(path, migrate)
            }
        }
    }

    fn open_at(path: &Path, migrate: Migrate) -> Result<Self, String> {
        let connection = Connection::open(path).map_err(|error| error.to_string())?;
        Self::prepare(connection, migrate)
    }

    #[cfg(test)]
    pub(crate) fn in_memory() -> Self {
        Self::in_memory_with(migrate)
    }

    #[cfg(test)]
    pub(crate) fn in_memory_with(migrate: Migrate) -> Self {
        Self::prepare(
            Connection::open_in_memory().expect("in-memory sqlite"),
            migrate,
        )
        .expect("in-memory schema")
    }

    fn prepare(connection: Connection, migrate: Migrate) -> Result<Self, String> {
        connection
            .busy_timeout(Duration::from_secs(2))
            .map_err(|error| error.to_string())?;
        // WAL keeps readers and the writer from blocking each other and makes
        // each committed batch durable across a crash.
        connection
            .pragma_update(None, "journal_mode", "WAL")
            .map_err(|error| error.to_string())?;
        connection
            .pragma_update(None, "synchronous", "NORMAL")
            .map_err(|error| error.to_string())?;
        migrate(&connection).map_err(|error| error.to_string())?;
        Ok(Self {
            connection: Mutex::new(connection),
        })
    }

    /// Run `work` with the connection. A panic in an earlier holder poisons
    /// the lock, but SQLite rolled back that transaction, so the connection is
    /// still sound and is reused rather than disabling the browser's data.
    pub(crate) fn with<T>(
        &self,
        work: impl FnOnce(&mut Connection) -> rusqlite::Result<T>,
    ) -> Result<T, String> {
        let mut connection = self
            .connection
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        work(&mut connection).map_err(|_error| {
            tracing::warn!(target: "browser", "browser data query failed");
            "Browser data is unavailable right now. Try again.".to_owned()
        })
    }
}

fn migrate(connection: &Connection) -> rusqlite::Result<()> {
    let version: i64 = connection.pragma_query_value(None, "user_version", |row| row.get(0))?;
    if version < 1 {
        connection.execute_batch(SCHEMA_V1)?;
    }
    if version < 2 {
        connection.execute_batch(SCHEMA_V2)?;
    }
    if version < 3 {
        connection.execute_batch(crate::browser::history::icons::SCHEMA)?;
    }
    if version < SCHEMA_VERSION {
        connection.pragma_update(None, "user_version", SCHEMA_VERSION)?;
    }
    Ok(())
}

fn set_aside_path(path: &Path) -> PathBuf {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or(0);
    with_suffix(path, &format!(".unreadable-{stamp}"))
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(suffix);
    path.with_file_name(name)
}

#[cfg(test)]
mod tests {
    use super::{migrate, BrowserStore, SCHEMA_V1, SCHEMA_VERSION};
    use rusqlite::Connection;

    #[test]
    fn a_file_sqlite_cannot_read_is_set_aside_and_replaced() {
        let dir = std::env::temp_dir().join(format!("exec-browser-store-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("browser.sqlite");
        std::fs::write(&path, b"this is not a sqlite database, just junk bytes").unwrap();

        let store = BrowserStore::open(&path).expect("a fresh store replaces the bad file");
        let rows: i64 = store
            .with(|connection| {
                connection.query_row("SELECT COUNT(*) FROM history", [], |row| row.get(0))
            })
            .unwrap();

        assert_eq!(rows, 0);
        let set_aside = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .any(|entry| entry.file_name().to_string_lossy().contains(".unreadable-"));
        assert!(set_aside, "the unreadable file is kept for recovery");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn reopening_keeps_rows_and_schema_version() {
        let dir = std::env::temp_dir().join(format!("exec-browser-store-{}", uuid::Uuid::new_v4()));
        let path = dir.join("browser.sqlite");
        {
            let store = BrowserStore::open(&path).unwrap();
            store
                .with(|connection| {
                    connection.execute(
                        "INSERT INTO history (url, title, last_visit_ms) VALUES ('https://a.com/', 'A', 1)",
                        [],
                    )
                })
                .unwrap();
        }
        let store = BrowserStore::open(&path).unwrap();
        let (rows, version): (i64, i64) = store
            .with(|connection| {
                let rows =
                    connection.query_row("SELECT COUNT(*) FROM history", [], |row| row.get(0))?;
                let version =
                    connection.pragma_query_value(None, "user_version", |row| row.get(0))?;
                Ok((rows, version))
            })
            .unwrap();
        assert_eq!((rows, version), (1, SCHEMA_VERSION));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn upgrades_a_version_1_file_without_losing_rows() {
        let connection = Connection::open_in_memory().unwrap();
        connection.execute_batch(SCHEMA_V1).unwrap();
        connection.pragma_update(None, "user_version", 1).unwrap();
        connection
            .execute(
                "INSERT INTO history (url, last_visit_ms) VALUES ('https://a.com/', 1)",
                [],
            )
            .unwrap();
        let store = BrowserStore::prepare(connection, migrate).unwrap();
        let (rows, profiles): (i64, i64) = store
            .with(|c| {
                Ok((
                    c.query_row("SELECT COUNT(*) FROM history", [], |row| row.get(0))?,
                    c.query_row("SELECT COUNT(*) FROM imported_profile", [], |row| {
                        row.get(0)
                    })?,
                ))
            })
            .unwrap();
        assert_eq!((rows, profiles), (1, 0));
    }
}
