//! Reading a live Chrome profile without disturbing it.
//!
//! Chrome keeps each profile's cookies in a SQLite database that stays locked
//! while Chrome runs. To read it without asking the person to quit their
//! browser, it is read from a private, consistent copy (`db_copy`); the
//! person's real profile is never touched. Cookie values come back still
//! encrypted - `crypto` turns them into text with the key from the login
//! Keychain.

use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::Connection;

use super::db_copy::DbCopy;
use super::{identity, ImportBrowser, ImportProfile};

const KEYCHAIN_SERVICE: &str = "Chrome Safe Storage";
const KEYCHAIN_ACCOUNT: &str = "Chrome";

/// Chrome's cookie database version that started prefixing each value with
/// the SHA-256 of its host.
const HOST_HASH_VERSION: i64 = 24;

/// One decrypt-pending cookie row read from a profile database, with every
/// attribute Chrome keeps, so the copy behaves exactly like the original.
pub struct RawCookie {
    /// Chrome's `host_key`: ".example.com" for a domain cookie, "example.com"
    /// for a host-only one. The leading dot is meaningful and kept.
    pub host: String,
    pub name: String,
    pub encrypted_value: Vec<u8>,
    pub path: String,
    pub secure: bool,
    pub http_only: bool,
    /// Chrome's `samesite`: -1 unspecified, 0 none, 1 lax, 2 strict.
    pub same_site: i64,
    /// Microseconds since 1601-01-01 UTC, or 0.
    pub expires_utc: i64,
    pub has_expires: bool,
    /// Partitioned (CHIPS) cookies belong to one top-level site only.
    pub partitioned: bool,
}

/// Cookies of one profile, plus whether values carry the host hash.
pub struct ChromeCookies {
    pub rows: Vec<RawCookie>,
    pub hashed_values: bool,
    /// The latest change among `rows` (Chrome time), when Chrome records
    /// changes; the next read may start from it.
    pub newest: Option<i64>,
}

/// The user's Chrome data directory, if Chrome is installed for this account.
pub(super) fn chrome_root() -> Option<PathBuf> {
    let home = std::env::var_os("HOME")?;
    let root = PathBuf::from(home).join("Library/Application Support/Google/Chrome");
    root.is_dir().then_some(root)
}

/// The profile folder the dialog chose, only if it is a real profile directly
/// under the Chrome root. The path comes from the UI, so it is never trusted
/// to point at a database to decrypt.
pub fn resolve_profile_dir(path: &str) -> Result<PathBuf, String> {
    let invalid = || "That browser profile is not available.".to_owned();
    let root = chrome_root()
        .and_then(|root| root.canonicalize().ok())
        .ok_or_else(invalid)?;
    let dir = Path::new(path).canonicalize().map_err(|_| invalid())?;
    (dir.parent() == Some(root.as_path()) && dir.join("Cookies").is_file())
        .then_some(dir)
        .ok_or_else(invalid)
}

/// Describe Chrome as an import source, listing its profiles.
///
/// Marked unavailable, with a plain reason, when Chrome is not installed or has
/// no readable profile - the dialog shows the reason rather than an empty list.
pub fn describe_source() -> ImportBrowser {
    let Some(root) = chrome_root() else {
        return ImportBrowser {
            id: "chrome".to_owned(),
            name: "Google Chrome".to_owned(),
            available: false,
            reason: Some("Google Chrome is not installed for this account.".to_owned()),
            profiles: Vec::new(),
        };
    };
    let profiles = discover_profiles(&root);
    let available = !profiles.is_empty();
    ImportBrowser {
        id: "chrome".to_owned(),
        name: "Google Chrome".to_owned(),
        available,
        reason: if available {
            None
        } else {
            Some("No Chrome profiles were found.".to_owned())
        },
        profiles,
    }
}

/// Find every profile folder under a Chrome root that has a cookie database.
pub fn discover_profiles(root: &Path) -> Vec<ImportProfile> {
    let identities = identity::read_profile_identities(root);
    let mut profiles = Vec::new();
    let Ok(entries) = fs::read_dir(root) else {
        return profiles;
    };
    for entry in entries.flatten() {
        let dir = entry.path();
        let cookies = dir.join("Cookies");
        if !cookies.is_file() {
            continue;
        }
        let Some(folder) = dir.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        // "Default" and "Profile N" are the only Chrome profile folder shapes;
        // everything else under the root (Crashpad, etc.) is skipped by the
        // Cookies-file gate above, so no extra name filter is needed here.
        let identity = identity::of_folder(&identities, folder, &dir);
        profiles.push(ImportProfile {
            id: folder.to_owned(),
            name: identity.name,
            email: identity.email,
            picture: identity.picture,
            path: dir.to_string_lossy().into_owned(),
            cookie_count: count_cookies(&cookies).unwrap_or(0),
        });
    }
    profiles.sort_by(|left, right| left.name.cmp(&right.name));
    profiles
}

/// Count cookies in a profile, for a quiet hint in the dialog.
fn count_cookies(cookies: &Path) -> Result<u32, String> {
    let copy = DbCopy::open(cookies)?;
    let count = copy
        .connection()
        .query_row("SELECT COUNT(*) FROM cookies", [], |row| {
            row.get::<_, i64>(0)
        })
        .map_err(|_| "Could not read cookies.".to_owned())?;
    Ok(u32::try_from(count).unwrap_or(0))
}

/// Read a profile's cookies as still-encrypted rows: those changed after
/// `since` (Chrome time: microseconds since 1601-01-01 UTC), or all of them.
/// A Chrome that records no change times always gives all of them.
pub fn read_cookies(profile_dir: &Path, since: Option<i64>) -> Result<ChromeCookies, String> {
    let copy = DbCopy::open(&profile_dir.join("Cookies"))?;
    collect_cookies(copy.connection(), since)
}

fn collect_cookies(connection: &Connection, since: Option<i64>) -> Result<ChromeCookies, String> {
    let version = connection
        .query_row("SELECT value FROM meta WHERE key = 'version'", [], |row| {
            row.get::<_, String>(0)
        })
        .ok()
        .and_then(|value| value.parse::<i64>().ok())
        .unwrap_or(0);
    let tracks_changes = has_column(connection, "cookies", "last_update_utc");
    let sql = format!(
        "SELECT host_key, name, encrypted_value, path, is_secure, is_httponly, samesite, \
         expires_utc, has_expires, top_frame_site_key, {changed} FROM cookies WHERE {changed} > ?1",
        changed = if tracks_changes {
            "last_update_utc"
        } else {
            "0"
        },
    );
    let since = since.filter(|_| tracks_changes).unwrap_or(i64::MIN);
    let mut statement = connection
        .prepare(&sql)
        .map_err(|_| "This Chrome version is not supported yet.".to_owned())?;
    let mut newest: Option<i64> = None;
    let rows: Vec<RawCookie> = statement
        .query_map([since], |row| {
            let changed: i64 = row.get(10)?;
            Ok((
                changed,
                RawCookie {
                    host: row.get(0)?,
                    name: row.get(1)?,
                    encrypted_value: row.get(2)?,
                    path: row.get(3)?,
                    secure: row.get::<_, i64>(4)? != 0,
                    http_only: row.get::<_, i64>(5)? != 0,
                    same_site: row.get(6)?,
                    expires_utc: row.get(7)?,
                    has_expires: row.get::<_, i64>(8)? != 0,
                    partitioned: !row.get::<_, String>(9)?.is_empty(),
                },
            ))
        })
        .map_err(|_| "Could not read cookies.".to_owned())?
        .flatten()
        .map(|(changed, cookie)| {
            newest = newest.max(Some(changed));
            cookie
        })
        .collect();
    Ok(ChromeCookies {
        rows,
        hashed_values: version >= HOST_HASH_VERSION,
        newest: newest.filter(|_| tracks_changes),
    })
}

/// Whether `table` has `column`, for columns newer Chrome versions added.
pub(super) fn has_column(connection: &Connection, table: &str, column: &str) -> bool {
    connection
        .query_row(
            "SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2",
            [table, column],
            |_| Ok(()),
        )
        .is_ok()
}

/// Read Chrome's cookie-encryption password from the login Keychain.
///
/// This is the one call that reaches outside the process; macOS prompts for
/// access the first time. A failure is reported as text the person can act on,
/// never a panic.
pub fn safe_storage_password() -> Result<Vec<u8>, String> {
    keyring::Entry::new(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT)
        .and_then(|entry| entry.get_secret())
        .map_err(|_| "Exec could not read Chrome's encryption key from your Keychain.".to_owned())
}

#[cfg(test)]
#[path = "chrome_tests.rs"]
mod tests;
