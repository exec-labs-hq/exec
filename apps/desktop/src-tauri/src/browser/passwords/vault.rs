//! Saved passwords: the secret in the Keychain, the listing in the browser store.
//!
//! ```text
//!   Keychain  service "com.exec.browser.passwords", account = login id -> password
//!   store     logins(id, origin, username, created, last used)       -> no secret
//! ```
//!
//! Writes order the two so a failure never leaves a listed login without its
//! password: save writes the secret first and rolls it back if the listing
//! fails; delete removes the listing even if the secret is already gone.
//! Everything here blocks (disk, Keychain) and runs on worker threads only.

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use zeroize::Zeroizing;

use crate::browser::history::recorder::now_ms;
use crate::browser::profile::store::BrowserStore;

const KEYCHAIN_SERVICE: &str = "com.exec.browser.passwords";

/// One saved login as the UI sees it. Never carries the password.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedLogin {
    pub id: String,
    pub origin: String,
    pub username: String,
    pub last_used_ms: i64,
}

/// How a sign-in compares to what is already saved.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Known {
    New,
    Same,
    Changed,
}

pub(crate) fn list(store: &BrowserStore) -> Result<Vec<SavedLogin>, String> {
    store.with(|c| {
        select(
            c,
            // By site name, ignoring the scheme, as people read the list.
            "ORDER BY substr(origin, instr(origin, '://') + 3), username",
            params![],
        )
    })
}

pub(crate) fn for_origin(store: &BrowserStore, origin: &str) -> Result<Vec<SavedLogin>, String> {
    store.with(|c| {
        select(
            c,
            "WHERE origin = ?1 ORDER BY last_used_ms DESC",
            params![origin],
        )
    })
}

pub(crate) fn get(store: &BrowserStore, id: &str) -> Result<Option<SavedLogin>, String> {
    Ok(store
        .with(|c| select(c, "WHERE id = ?1", params![id]))?
        .pop())
}

/// Compare a sign-in with the saved one for the same site and username.
pub(crate) fn known(
    store: &BrowserStore,
    origin: &str,
    username: &str,
    password: &str,
) -> Result<Known, String> {
    let Some(id) = find_id(store, origin, username)? else {
        return Ok(Known::New);
    };
    Ok(match read_secret(&id) {
        Ok(saved) if saved.as_str() == password => Known::Same,
        _ => Known::Changed,
    })
}

/// Save or update one login.
pub(crate) fn save(
    store: &BrowserStore,
    origin: &str,
    username: &str,
    password: &str,
) -> Result<(), String> {
    let existing = find_id(store, origin, username)?;
    let id = existing
        .clone()
        .unwrap_or_else(|| uuid::Uuid::new_v4().simple().to_string());
    write_secret(&id, password)?;
    let now = now_ms();
    let listed = store.with(|c| {
        c.execute(
            "INSERT INTO logins (id, origin, username, created_ms, last_used_ms) VALUES (?1, ?2, ?3, ?4, ?4)
             ON CONFLICT (origin, username) DO UPDATE SET last_used_ms = excluded.last_used_ms",
            params![id, origin, username, now],
        )
    });
    if let Err(error) = listed {
        if existing.is_none() {
            let _ = delete_secret(&id);
        }
        return Err(error);
    }
    Ok(())
}

/// Add an imported login unless one is already saved for that site and
/// username; what the person saved in Exec always wins. True if added.
pub(crate) fn import(
    store: &BrowserStore,
    origin: &str,
    username: &str,
    password: &str,
) -> Result<bool, String> {
    if find_id(store, origin, username)?.is_some() {
        return Ok(false);
    }
    save(store, origin, username, password).map(|()| true)
}

/// The password for a fill, marking the login as just used.
pub(crate) fn reveal_for_fill(store: &BrowserStore, id: &str) -> Result<Zeroizing<String>, String> {
    let secret = read_secret(id)?;
    store.with(|c| {
        c.execute(
            "UPDATE logins SET last_used_ms = ?2 WHERE id = ?1",
            params![id, now_ms()],
        )
    })?;
    Ok(secret)
}

pub(crate) fn delete(store: &BrowserStore, id: &str) -> Result<(), String> {
    let _ = delete_secret(id);
    store.with(|c| c.execute("DELETE FROM logins WHERE id = ?1", params![id]))?;
    Ok(())
}

/// Remove every saved login with its Keychain secret, for a profile being
/// removed. Stops at the first secret the Keychain keeps, leaving that login
/// listed, so a later retry still knows which secret to remove.
pub(crate) fn purge_all(store: &BrowserStore) -> Result<(), String> {
    for login in list(store)? {
        delete_secret(&login.id)?;
        store.with(|c| c.execute("DELETE FROM logins WHERE id = ?1", params![login.id]))?;
    }
    Ok(())
}

fn find_id(store: &BrowserStore, origin: &str, username: &str) -> Result<Option<String>, String> {
    store.with(|c| {
        c.query_row(
            "SELECT id FROM logins WHERE origin = ?1 AND username = ?2",
            params![origin, username],
            |row| row.get(0),
        )
        .optional()
    })
}

fn select(
    connection: &Connection,
    tail: &str,
    args: impl rusqlite::Params,
) -> rusqlite::Result<Vec<SavedLogin>> {
    let sql = format!("SELECT id, origin, username, last_used_ms FROM logins {tail}");
    let mut statement = connection.prepare_cached(&sql)?;
    let rows = statement.query_map(args, |row| {
        Ok(SavedLogin {
            id: row.get(0)?,
            origin: row.get(1)?,
            username: row.get(2)?,
            last_used_ms: row.get(3)?,
        })
    })?;
    rows.collect()
}

fn entry(id: &str) -> Result<keyring::Entry, String> {
    if crate::qa::enabled() {
        return Err("Saved passwords are unavailable in isolated QA.".into());
    }
    keyring::Entry::new(KEYCHAIN_SERVICE, id).map_err(|_| KEYCHAIN_ERROR.to_owned())
}

const KEYCHAIN_ERROR: &str = "Exec could not reach your Keychain. Try again.";

fn read_secret(id: &str) -> Result<Zeroizing<String>, String> {
    entry(id)?
        .get_password()
        .map(Zeroizing::new)
        .map_err(|_| KEYCHAIN_ERROR.to_owned())
}

fn write_secret(id: &str, password: &str) -> Result<(), String> {
    entry(id)?
        .set_password(password)
        .map_err(|_| KEYCHAIN_ERROR.to_owned())
}

fn delete_secret(id: &str) -> Result<(), String> {
    match entry(id)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err(KEYCHAIN_ERROR.to_owned()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn insert(store: &BrowserStore, id: &str, origin: &str, username: &str, last_used: i64) {
        store
            .with(|c| {
                c.execute(
                    "INSERT INTO logins (id, origin, username, created_ms, last_used_ms) VALUES (?1, ?2, ?3, 0, ?4)",
                    params![id, origin, username, last_used],
                )
            })
            .unwrap();
    }

    #[test]
    fn logins_are_listed_per_exact_origin_most_recent_first() {
        let store = BrowserStore::in_memory();
        insert(&store, "1", "https://a.com", "old", 1);
        insert(&store, "2", "https://a.com", "new", 2);
        insert(&store, "3", "https://sub.a.com", "other", 3);

        let logins = for_origin(&store, "https://a.com").unwrap();

        assert_eq!(
            logins
                .iter()
                .map(|l| l.username.as_str())
                .collect::<Vec<_>>(),
            vec!["new", "old"]
        );
        assert_eq!(list(&store).unwrap().len(), 3);
        assert_eq!(
            get(&store, "3").unwrap().unwrap().origin,
            "https://sub.a.com"
        );
        assert!(get(&store, "missing").unwrap().is_none());
    }

    #[test]
    fn one_login_per_site_and_username() {
        let store = BrowserStore::in_memory();
        insert(&store, "1", "https://a.com", "me", 1);

        let duplicate = store.with(|c| {
            c.execute(
                "INSERT INTO logins (id, origin, username, created_ms, last_used_ms) VALUES ('2', 'https://a.com', 'me', 0, 0)",
                [],
            )
        });

        assert!(duplicate.is_err());
        assert_eq!(
            find_id(&store, "https://a.com", "me").unwrap().as_deref(),
            Some("1")
        );
        assert!(matches!(
            known(&store, "https://a.com", "you", "pw"),
            Ok(Known::New)
        ));
    }
}
