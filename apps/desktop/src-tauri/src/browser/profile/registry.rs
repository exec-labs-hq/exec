//! Which browser profiles exist, which one is in use, and where each keeps
//! its data. Pure SQL over one connection, so every rule is unit-tested.
//!
//! ```text
//!   browser/profiles.sqlite                 this registry
//!   browser/browser.sqlite                  the first profile's history and logins
//!   browser/profiles/<id>/browser.sqlite    every later profile's
//!   WebKit store                            the first: BROWSER_DATA_STORE_ID; later: <id>
//! ```
//!
//! The first profile keeps the file and WebKit store the single-profile
//! browser used, so upgrading moves no data. A profile being removed is marked
//! `deleting` first and its row goes last, so an interrupted removal is found
//! and finished at the next launch. How far each profile has synced lives
//! beside it (`sync_marks`).

use std::path::{Path, PathBuf};

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use crate::browser::BROWSER_DATA_STORE_ID;

/// The profile every install starts with.
pub(crate) const DEFAULT_PROFILE_ID: &str = "default";
pub(crate) const DEFAULT_PROFILE_NAME: &str = "Default";
const STORE_FILE: &str = "browser.sqlite";
const PROFILES_DIR: &str = "profiles";

const SCHEMA_VERSION: i64 = 2;
const SCHEMA_V1: &str = "
CREATE TABLE IF NOT EXISTS profiles (
    id            TEXT PRIMARY KEY NOT NULL,
    name          TEXT NOT NULL,
    email         TEXT,
    picture       TEXT,
    chrome_folder TEXT,
    created_ms    INTEGER NOT NULL,
    synced_ms     INTEGER,
    deleting      INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS profiles_by_chrome_folder ON profiles (chrome_folder)
    WHERE chrome_folder IS NOT NULL AND deleting = 0;
CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL
);
";
const ACTIVE_KEY: &str = "active_profile";

/// One profile, shaped for the UI.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileRecord {
    pub id: String,
    pub name: String,
    pub email: Option<String>,
    /// A `data:` URL of the account picture.
    pub picture: Option<String>,
    /// The Chrome profile folder ("Profile 1") this profile syncs from.
    pub chrome_folder: Option<String>,
    pub created_ms: i64,
    /// When it last imported or synced; cleared with its browsing data.
    pub synced_ms: Option<i64>,
}

/// Who a Chrome profile is, as recorded on the profile that syncs from it.
pub(crate) struct Identity<'a> {
    pub name: &'a str,
    pub email: Option<&'a str>,
    pub picture: Option<&'a str>,
}

pub(crate) fn migrate(connection: &Connection) -> rusqlite::Result<()> {
    let version: i64 = connection.pragma_query_value(None, "user_version", |row| row.get(0))?;
    if version < 1 {
        connection.execute_batch(SCHEMA_V1)?;
    }
    if version < 2 {
        connection.execute_batch(super::sync_marks::SCHEMA)?;
    }
    if version < SCHEMA_VERSION {
        connection.pragma_update(None, "user_version", SCHEMA_VERSION)?;
    }
    Ok(())
}

/// The data file of profile `id` under the browser folder. `None` for an id
/// Exec never mints, so a bad row can never name a path outside it.
pub(crate) fn store_path(browser_dir: &Path, id: &str) -> Option<PathBuf> {
    if id == DEFAULT_PROFILE_ID {
        return Some(browser_dir.join(STORE_FILE));
    }
    data_store_id(id)?;
    Some(browser_dir.join(PROFILES_DIR).join(id).join(STORE_FILE))
}

/// The WebKit data store of profile `id`.
pub(crate) fn data_store_id(id: &str) -> Option<[u8; 16]> {
    if id == DEFAULT_PROFILE_ID {
        return Some(BROWSER_DATA_STORE_ID);
    }
    let uuid = uuid::Uuid::try_parse(id).ok()?;
    // Only the simple form Exec mints, so one profile has exactly one id.
    (uuid.simple().to_string() == id).then(|| *uuid.as_bytes())
}

pub(crate) fn new_profile_id() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

const COLUMNS: &str = "id, name, email, picture, chrome_folder, created_ms, synced_ms";

fn read(row: &rusqlite::Row<'_>) -> rusqlite::Result<ProfileRecord> {
    Ok(ProfileRecord {
        id: row.get(0)?,
        name: row.get(1)?,
        email: row.get(2)?,
        picture: row.get(3)?,
        chrome_folder: row.get(4)?,
        created_ms: row.get(5)?,
        synced_ms: row.get(6)?,
    })
}

/// Every profile not being removed, oldest first.
pub(crate) fn list(connection: &Connection) -> rusqlite::Result<Vec<ProfileRecord>> {
    let sql = format!("SELECT {COLUMNS} FROM profiles WHERE deleting = 0 ORDER BY created_ms, id");
    let mut statement = connection.prepare_cached(&sql)?;
    let rows = statement.query_map([], read)?;
    rows.collect()
}

pub(crate) fn get(connection: &Connection, id: &str) -> rusqlite::Result<Option<ProfileRecord>> {
    let sql = format!("SELECT {COLUMNS} FROM profiles WHERE id = ?1 AND deleting = 0");
    connection.query_row(&sql, params![id], read).optional()
}

pub(crate) fn insert(connection: &Connection, profile: &ProfileRecord) -> rusqlite::Result<()> {
    connection.execute(
        "INSERT INTO profiles (id, name, email, picture, chrome_folder, created_ms, synced_ms)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            profile.id,
            profile.name,
            profile.email,
            profile.picture,
            profile.chrome_folder,
            profile.created_ms,
            profile.synced_ms
        ],
    )?;
    Ok(())
}

/// The profile that syncs from a Chrome folder, if any.
pub(crate) fn by_chrome_folder(
    connection: &Connection,
    folder: &str,
) -> rusqlite::Result<Option<String>> {
    connection
        .query_row(
            "SELECT id FROM profiles WHERE chrome_folder = ?1 AND deleting = 0",
            params![folder],
            |row| row.get(0),
        )
        .optional()
}

/// Link a profile to a Chrome folder and take on its identity, as of `at_ms`.
pub(crate) fn record_sync(
    connection: &Connection,
    id: &str,
    folder: &str,
    who: &Identity<'_>,
    at_ms: i64,
) -> rusqlite::Result<()> {
    connection.execute(
        "UPDATE profiles SET name = ?2, email = ?3, picture = ?4, chrome_folder = ?5, synced_ms = ?6
         WHERE id = ?1 AND deleting = 0",
        params![id, who.name, who.email, who.picture, folder, at_ms],
    )?;
    Ok(())
}

/// Its sign-ins and history were cleared, so it is no longer in sync with
/// Chrome, and the next sync reads them in full. Its passwords were kept.
pub(crate) fn clear_synced(connection: &mut Connection, id: &str) -> rusqlite::Result<()> {
    use super::sync_marks::{forget, SyncKind};
    let transaction = connection.transaction()?;
    transaction.execute(
        "UPDATE profiles SET synced_ms = NULL WHERE id = ?1",
        params![id],
    )?;
    forget(&transaction, id, &[SyncKind::History, SyncKind::Cookies])?;
    transaction.commit()
}

pub(crate) fn active(connection: &Connection) -> rusqlite::Result<Option<String>> {
    connection
        .query_row(
            "SELECT value FROM settings WHERE key = ?1",
            params![ACTIVE_KEY],
            |row| row.get(0),
        )
        .optional()
}

pub(crate) fn set_active(connection: &Connection, id: &str) -> rusqlite::Result<()> {
    connection.execute(
        "INSERT INTO settings (key, value) VALUES (?1, ?2)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        params![ACTIVE_KEY, id],
    )?;
    Ok(())
}

pub(crate) fn mark_deleting(connection: &Connection, id: &str) -> rusqlite::Result<()> {
    connection.execute(
        "UPDATE profiles SET deleting = 1 WHERE id = ?1",
        params![id],
    )?;
    Ok(())
}

/// Profiles whose removal has not finished.
pub(crate) fn deleting(connection: &Connection) -> rusqlite::Result<Vec<String>> {
    let mut statement = connection.prepare_cached("SELECT id FROM profiles WHERE deleting = 1")?;
    let rows = statement.query_map([], |row| row.get(0))?;
    rows.collect()
}

/// The last step of a removal, once all of its data is gone.
pub(crate) fn remove(connection: &mut Connection, id: &str) -> rusqlite::Result<()> {
    let transaction = connection.transaction()?;
    super::sync_marks::forget(&transaction, id, &super::sync_marks::ALL_KINDS)?;
    transaction.execute(
        "DELETE FROM profiles WHERE id = ?1 AND deleting = 1",
        params![id],
    )?;
    transaction.commit()
}

/// "Profile N" with the smallest N from 2 that no profile is named.
pub(crate) fn next_profile_name(profiles: &[ProfileRecord]) -> String {
    (2..)
        .map(|n| format!("Profile {n}"))
        .find(|name| profiles.iter().all(|profile| &profile.name != name))
        .unwrap_or_else(|| "Profile".to_owned())
}

/// The profile to use at launch: the one last in use, else the oldest.
///
/// The browser is never left without a profile: with none, the default one is
/// kept if it was being removed, or created from `adopt`.
pub(crate) fn resolve_active(
    connection: &Connection,
    adopt: impl FnOnce() -> ProfileRecord,
) -> rusqlite::Result<String> {
    if list(connection)?.is_empty() {
        connection.execute(
            "UPDATE profiles SET deleting = 0 WHERE id = ?1",
            params![DEFAULT_PROFILE_ID],
        )?;
        if list(connection)?.is_empty() {
            insert(connection, &adopt())?;
        }
    }
    if let Some(id) = active(connection)? {
        if get(connection, &id)?.is_some() {
            return Ok(id);
        }
    }
    let first = list(connection)?
        .into_iter()
        .next()
        .map(|profile| profile.id)
        .unwrap_or_else(|| DEFAULT_PROFILE_ID.to_owned());
    set_active(connection, &first)?;
    Ok(first)
}

#[cfg(test)]
#[path = "registry_tests.rs"]
mod tests;
