//! A private, consistent copy of a database Chrome may be writing right now.
//!
//! Chrome keeps its profile databases locked, so they are read from a copy.
//! Chrome saves with a journal: an unfinished save has changed the database
//! file and kept the old pages in `<name>-journal`. A copy of the file alone
//! can therefore be half-saved, so the journal is copied with it, and SQLite
//! rolls the unfinished save back when the copy is opened.
//!
//! ```text
//!   file ─▶ journal ─▶ wal ─▶ shm      copied in this order
//!   open the copy (writable: it is ours) ─▶ SQLite undoes an unfinished save
//!   quick_check ─▶ ok: read it | not ok: copy again (bounded)
//!   dropped ─▶ every copied file is deleted, on success and on error
//! ```
//!
//! The file is copied before its journal: a save that starts in between has
//! already written its journal, so the copy can still be rolled back.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::{Connection, OpenFlags};

/// Every file SQLite may keep beside a database.
const SUFFIXES: [&str; 4] = ["", "-journal", "-wal", "-shm"];
/// A copy caught mid-save is retried this many times in all.
const ATTEMPTS: u32 = 3;
const RETRY_DELAY: Duration = Duration::from_millis(100);

const UNREADABLE: &str = "Could not read the browser profile.";

pub(super) struct DbCopy {
    /// Always `Some` until dropped; closed before the files are deleted.
    connection: Option<Connection>,
    base: PathBuf,
}

impl DbCopy {
    /// Copy `source` and open the copy, retrying a copy caught mid-save.
    pub(super) fn open(source: &Path) -> Result<Self, String> {
        let mut attempt = 1;
        loop {
            let base =
                std::env::temp_dir().join(format!("exec-import-{}", uuid::Uuid::new_v4().simple()));
            match Self::open_at(source, base) {
                Ok(copy) => return Ok(copy),
                Err(error) if attempt >= ATTEMPTS => return Err(error),
                Err(_) => {
                    attempt += 1;
                    std::thread::sleep(RETRY_DELAY);
                }
            }
        }
    }

    /// One attempt, copying to `base`.
    fn open_at(source: &Path, base: PathBuf) -> Result<Self, String> {
        let mut copy = Self {
            connection: None,
            base,
        };
        // From here on, `copy` deletes whatever was copied if anything fails.
        for suffix in SUFFIXES {
            let from = with_suffix(source, suffix);
            if from.is_file() {
                fs::copy(&from, with_suffix(&copy.base, suffix))
                    .map_err(|_| UNREADABLE.to_owned())?;
            }
        }
        let connection = Connection::open_with_flags(
            &copy.base,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(|_| UNREADABLE.to_owned())?;
        let verdict: String = connection
            .query_row("PRAGMA quick_check", [], |row| row.get(0))
            .map_err(|_| UNREADABLE.to_owned())?;
        if verdict != "ok" {
            return Err(UNREADABLE.to_owned());
        }
        copy.connection = Some(connection);
        Ok(copy)
    }

    pub(super) fn connection(&self) -> &Connection {
        self.connection
            .as_ref()
            .expect("a DbCopy is only handed out once its connection is open")
    }
}

impl Drop for DbCopy {
    fn drop(&mut self) {
        drop(self.connection.take());
        for suffix in SUFFIXES {
            let _ = fs::remove_file(with_suffix(&self.base, suffix));
        }
    }
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    PathBuf::from(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("exec-dbcopy-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn rows(copy: &DbCopy) -> Vec<String> {
        let mut statement = copy
            .connection()
            .prepare("SELECT v FROM t ORDER BY v")
            .unwrap();
        let rows = statement.query_map([], |row| row.get(0)).unwrap();
        rows.map(Result::unwrap).collect()
    }

    /// Leaves `db` as a crashed writer does mid-save: the file already holds
    /// the new rows, the journal still holds the old pages.
    fn interrupt_a_save(db: &Path) {
        let connection = Connection::open(db).unwrap();
        // A one-page cache makes SQLite spill the unsaved rows into the file.
        connection
            .execute_batch(
                "PRAGMA journal_mode = DELETE; PRAGMA cache_size = 1; BEGIN;
                 WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000)
                 INSERT INTO t SELECT 'unsaved-' || i FROM n;",
            )
            .unwrap();
        // Keep the file and journal exactly as they are now, then walk away
        // without committing or rolling back, as a crash would.
        let saved: Vec<(PathBuf, Vec<u8>)> = [db.to_path_buf(), with_suffix(db, "-journal")]
            .into_iter()
            .map(|path| {
                let bytes = fs::read(&path).unwrap();
                (path, bytes)
            })
            .collect();
        drop(connection);
        for (path, bytes) in saved {
            fs::write(path, bytes).unwrap();
        }
    }

    #[test]
    fn an_unfinished_save_is_rolled_back_in_the_copy() {
        let dir = temp_dir();
        let db = dir.join("History");
        Connection::open(&db)
            .unwrap()
            .execute_batch("CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('saved');")
            .unwrap();
        let saved_size = fs::metadata(&db).unwrap().len();
        interrupt_a_save(&db);
        assert!(
            fs::metadata(&db).unwrap().len() > saved_size,
            "the unsaved rows reached the file, so a copy of it alone is half-saved"
        );
        assert!(
            with_suffix(&db, "-journal").is_file(),
            "the save left its journal"
        );

        let copy = DbCopy::open(&db).unwrap();

        assert_eq!(rows(&copy), ["saved"]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_live_database_is_read_whole_and_left_byte_identical() {
        let dir = temp_dir();
        let db = dir.join("Cookies");
        // A running Chrome: its writer stays open, so the newest row is still
        // only in the write-ahead log.
        let writer = Connection::open(&db).unwrap();
        writer
            .execute_batch(
                "PRAGMA journal_mode = WAL; CREATE TABLE t (v TEXT);
                 INSERT INTO t VALUES ('live');",
            )
            .unwrap();
        let source: Vec<PathBuf> = ["", "-wal", "-shm"]
            .into_iter()
            .map(|suffix| with_suffix(&db, suffix))
            .collect();
        let before: Vec<Vec<u8>> = source.iter().map(|path| fs::read(path).unwrap()).collect();

        let copy = DbCopy::open(&db).unwrap();

        assert_eq!(rows(&copy), ["live"]);
        drop(copy);
        let after: Vec<Vec<u8>> = source.iter().map(|path| fs::read(path).unwrap()).collect();
        assert!(before == after, "the source files are never changed");
        drop(writer);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn every_copied_file_is_deleted_when_the_copy_is_dropped() {
        let dir = temp_dir();
        let db = dir.join("Cookies");
        Connection::open(&db)
            .unwrap()
            .execute_batch("CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('a');")
            .unwrap();
        fs::write(with_suffix(&db, "-journal"), b"").unwrap();

        let copy = DbCopy::open(&db).unwrap();
        let base = copy.base.clone();
        assert!(base.is_file());
        drop(copy);

        for suffix in SUFFIXES {
            assert!(!with_suffix(&base, suffix).exists(), "{suffix} left behind");
        }
        assert!(db.is_file(), "the source is never touched");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_file_that_is_not_a_database_fails_without_leaving_copies() {
        let dir = temp_dir();
        let db = dir.join("Login Data");
        fs::write(&db, b"not a database at all, just junk").unwrap();
        fs::write(with_suffix(&db, "-journal"), b"junk").unwrap();
        let base = dir.join("copy");

        assert!(DbCopy::open_at(&db, base.clone()).is_err());

        for suffix in SUFFIXES {
            assert!(!with_suffix(&base, suffix).exists(), "{suffix} left behind");
        }
        let _ = fs::remove_dir_all(&dir);
    }
}
