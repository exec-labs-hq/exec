//! A device-local index of completed speech, separate from workspace backups.

use std::fs;
use std::path::Path;
use std::time::Duration;

use rusqlite::{params, Connection, OpenFlags};

#[path = "query.rs"]
mod query;
pub(super) use query::list;
use serde::{Deserialize, Serialize};

const VERSION: i64 = 2;
const APPLICATION_ID: i64 = i32::from_be_bytes(*b"EXVH") as i64;
const ROW_LIMIT: i64 = 2_000;
const PAGE_SIZE: usize = 40;
pub(super) const MAX_TEXT_BYTES: usize = 16 * 1024;
const MAX_ID_BYTES: usize = 256;
const MAX_APP_BYTES: usize = 256;
const MAX_SEARCH_CHARS: usize = 256;
#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Kind {
    Voice,
    Dictation,
}

impl Kind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Voice => "voice",
            Self::Dictation => "dictation",
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Cursor {
    created_at: i64,
    id: String,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Query {
    search: Option<String>,
    kind: Option<Kind>,
    since: Option<i64>,
    cursor: Option<Cursor>,
    app_name: Option<String>,
}

impl Query {
    pub(super) fn valid(&self) -> bool {
        self.search.as_ref().is_none_or(|text| {
            text.len() <= MAX_SEARCH_CHARS * 4 && text.chars().count() <= MAX_SEARCH_CHARS
        }) && self.since.is_none_or(|since| since >= 0)
            && self
                .cursor
                .as_ref()
                .is_none_or(|cursor| cursor.created_at >= 0 && valid_id(&cursor.id))
            && self
                .app_name
                .as_ref()
                .is_none_or(|app| app.len() <= MAX_APP_BYTES)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Entry {
    id: String,
    kind: Kind,
    text: String,
    created_at: i64,
    app_name: Option<String>,
}

impl Entry {
    pub(crate) fn new(
        id: String,
        kind: Kind,
        text: &str,
        created_at: i64,
        app_name: Option<&str>,
    ) -> Option<Self> {
        let text = text.trim();
        if !valid_id(&id) || text.is_empty() || created_at < 0 {
            return None;
        }
        Some(Self {
            id,
            kind,
            text: clip(text, MAX_TEXT_BYTES).to_owned(),
            created_at,
            app_name: app_name
                .map(str::trim)
                .filter(|name| !name.is_empty())
                .map(|name| clip(name, MAX_APP_BYTES).to_owned()),
        })
    }
}

pub(super) fn clip(text: &str, max: usize) -> &str {
    &text[..text.floor_char_boundary(max.min(text.len()))]
}

pub(super) fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= MAX_ID_BYTES && !id.chars().any(char::is_control)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Page {
    entries: Vec<Entry>,
    next_cursor: Option<Cursor>,
    apps: Option<Vec<String>>,
    enabled: bool,
}

pub(super) fn open(root: &Path) -> Result<Connection, Box<dyn std::error::Error>> {
    // Protect the database and its side files together, outside workspace backups.
    let mut dir = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        dir.mode(0o700);
    }
    if let Err(error) = dir.create(root) {
        if error.kind() != std::io::ErrorKind::AlreadyExists {
            return Err(error.into());
        }
    }
    let metadata = fs::symlink_metadata(root)?;
    if !metadata.is_dir() {
        return Err(std::io::Error::other("invalid history directory").into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if metadata.permissions().mode() & 0o077 != 0 {
            return Err(std::io::Error::other("history directory is not private").into());
        }
    }
    let root = root.canonicalize()?;
    #[cfg(target_os = "macos")]
    super::backup::exclude(&root)?;
    let mut connection = Connection::open_with_flags(
        root.join("takes.sqlite"),
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    connection.busy_timeout(Duration::from_millis(500))?;
    initialize(&mut connection)?;
    connection.pragma_update(None, "journal_mode", "WAL")?;
    connection.pragma_update(None, "journal_size_limit", 0)?;
    Ok(connection)
}

pub(super) fn open_reader(root: &Path) -> Result<Connection, Box<dyn std::error::Error>> {
    let connection = Connection::open_with_flags(
        root.canonicalize()?.join("takes.sqlite"),
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    connection.busy_timeout(Duration::from_millis(500))?;
    Ok(connection)
}

fn initialize(connection: &mut Connection) -> rusqlite::Result<()> {
    connection.pragma_update(None, "secure_delete", true)?;
    let version =
        connection.pragma_query_value(None, "user_version", |row| row.get::<_, i64>(0))?;
    let application =
        connection.pragma_query_value(None, "application_id", |row| row.get::<_, i64>(0))?;
    if (application, version) == (APPLICATION_ID, VERSION) {
        return Ok(());
    }
    let tx = connection.transaction()?;
    match (application, version) {
        (0, 0) => {
            if !tx.query_row(
                "SELECT NOT EXISTS(SELECT 1 FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*')",
                [],
                |row| row.get::<_, bool>(0),
            )? {
                return Err(rusqlite::Error::InvalidQuery);
            }
            tx.execute_batch(include_str!("schema.sql"))?;
        }
        (APPLICATION_ID, 1) => tx.execute_batch("DROP INDEX IF EXISTS takes_device_date")?,
        _ => return Err(rusqlite::Error::InvalidQuery),
    }
    tx.execute_batch(
        "CREATE TABLE disabled_accounts(owner TEXT PRIMARY KEY) STRICT, WITHOUT ROWID;
         CREATE INDEX takes_account_app ON takes(owner, app_name) WHERE app_name IS NOT NULL;",
    )?;
    tx.pragma_update(None, "application_id", APPLICATION_ID)?;
    tx.pragma_update(None, "user_version", VERSION)?;
    tx.commit()
}

pub(super) fn insert(
    connection: &mut Connection,
    owner: &str,
    entry: Entry,
) -> rusqlite::Result<bool> {
    let tx = connection.transaction()?;
    if !enabled(&tx, owner)? {
        return Ok(false);
    }
    let inserted = tx.execute(
        "INSERT INTO takes(owner, id, kind, text, created_at, app_name)
         VALUES(?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(owner, id) DO NOTHING",
        params![
            owner,
            entry.id,
            entry.kind.as_str(),
            entry.text,
            entry.created_at,
            entry.app_name
        ],
    )? > 0;
    if inserted {
        tx.execute(
            "DELETE FROM takes
             WHERE owner = ?1 AND (created_at, id) < (
               SELECT created_at, id FROM takes WHERE owner = ?1
               ORDER BY created_at DESC, id DESC LIMIT 1 OFFSET ?2
             )",
            params![owner, ROW_LIMIT - 1],
        )?;
    }
    tx.commit()?;
    Ok(inserted)
}

pub(super) fn delete(connection: &Connection, owner: &str, id: &str) -> rusqlite::Result<bool> {
    Ok(connection.execute(
        "DELETE FROM takes WHERE owner = ?1 AND id = ?2",
        params![owner, id],
    )? > 0)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Status {
    enabled: bool,
    has_entries: bool,
}
pub(super) fn status(db: &Connection, owner: &str) -> rusqlite::Result<Status> {
    db.query_row(
        "SELECT NOT EXISTS(SELECT 1 FROM disabled_accounts WHERE owner = ?1),
                EXISTS(SELECT 1 FROM takes WHERE owner = ?1)",
        [owner],
        |row| {
            Ok(Status {
                enabled: row.get(0)?,
                has_entries: row.get(1)?,
            })
        },
    )
}

fn enabled(db: &Connection, owner: &str) -> rusqlite::Result<bool> {
    db.query_row(
        "SELECT NOT EXISTS(SELECT 1 FROM disabled_accounts WHERE owner = ?1)",
        [owner],
        |row| row.get(0),
    )
}

pub(super) fn set_enabled(db: &Connection, owner: &str, desired: bool) -> rusqlite::Result<bool> {
    let sql = if desired {
        "DELETE FROM disabled_accounts WHERE owner = ?1"
    } else {
        "INSERT INTO disabled_accounts(owner) VALUES (?1) ON CONFLICT DO NOTHING"
    };
    Ok(db.execute(sql, [owner])? > 0)
}

pub(super) fn clear(db: &Connection, owner: &str) -> rusqlite::Result<()> {
    db.execute("DELETE FROM takes WHERE owner = ?1", [owner])?;
    Ok(())
}

pub(super) fn purge(db: &mut Connection, owner: &str) -> rusqlite::Result<()> {
    let tx = db.transaction()?;
    clear(&tx, owner)?;
    set_enabled(&tx, owner, true)?;
    tx.commit()
}

#[cfg(test)]
#[path = "store_tests.rs"]
mod tests;
