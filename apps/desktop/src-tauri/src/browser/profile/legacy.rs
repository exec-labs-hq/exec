//! Adopting the single-profile browser as the first profile.
//!
//! Before profiles, the browser recorded whose Chrome sign-ins it imported in
//! its data file's `imported_profile` row. The first profile keeps that data
//! file, so it takes that identity, and links to the Chrome profile signed in
//! with the same email when exactly one is, so Sync works without a re-import.

use std::path::Path;

use rusqlite::OptionalExtension;

use super::registry::{ProfileRecord, DEFAULT_PROFILE_ID, DEFAULT_PROFILE_NAME};
use super::store::BrowserStore;
use crate::browser::history::recorder::now_ms;
use crate::browser::import::chrome_folder_for_email;

struct Imported {
    name: String,
    email: Option<String>,
    picture: Option<String>,
    imported_ms: i64,
}

/// The first profile's record, for a registry being created.
pub(super) fn default_profile(browser_dir: &Path) -> ProfileRecord {
    let imported = read_imported(browser_dir).unwrap_or_else(|_error| {
        tracing::warn!(target: "browser", "earlier browser profile could not be read");
        None
    });
    adopt(imported, now_ms(), chrome_folder_for_email)
}

fn adopt(
    imported: Option<Imported>,
    now_ms: i64,
    folder_for_email: impl FnOnce(&str) -> Option<String>,
) -> ProfileRecord {
    let mut profile = ProfileRecord {
        id: DEFAULT_PROFILE_ID.to_owned(),
        name: DEFAULT_PROFILE_NAME.to_owned(),
        email: None,
        picture: None,
        chrome_folder: None,
        created_ms: now_ms,
        synced_ms: None,
    };
    if let Some(imported) = imported {
        profile.chrome_folder = imported.email.as_deref().and_then(folder_for_email);
        profile.name = imported.name;
        profile.email = imported.email;
        profile.picture = imported.picture;
        profile.synced_ms = Some(imported.imported_ms);
    }
    profile
}

/// Only an existing file is read; a new install has nothing to adopt.
fn read_imported(browser_dir: &Path) -> Result<Option<Imported>, String> {
    let Some(path) = super::registry::store_path(browser_dir, DEFAULT_PROFILE_ID) else {
        return Ok(None);
    };
    if !path.is_file() {
        return Ok(None);
    }
    BrowserStore::open(&path)?.with(|connection| {
        connection
            .query_row(
                "SELECT name, email, picture, imported_ms FROM imported_profile WHERE id = 1",
                [],
                |row| {
                    Ok(Imported {
                        name: row.get(0)?,
                        email: row.get(1)?,
                        picture: row.get(2)?,
                        imported_ms: row.get(3)?,
                    })
                },
            )
            .optional()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_fresh_install_starts_with_a_plain_default_profile() {
        let profile = adopt(None, 7, |_| panic!("nothing to link"));
        assert_eq!(
            (
                profile.id.as_str(),
                profile.name.as_str(),
                profile.created_ms
            ),
            (DEFAULT_PROFILE_ID, DEFAULT_PROFILE_NAME, 7)
        );
        assert_eq!((profile.chrome_folder, profile.synced_ms), (None, None));
    }

    #[test]
    fn an_earlier_import_becomes_the_first_profile_linked_by_email() {
        let imported = Imported {
            name: "Ada".into(),
            email: Some("ada@example.com".into()),
            picture: Some("data:image/png;base64,AA==".into()),
            imported_ms: 3,
        };
        let profile = adopt(Some(imported), 7, |email| {
            (email == "ada@example.com").then(|| "Profile 1".to_owned())
        });
        assert_eq!(profile.name, "Ada");
        assert_eq!(profile.chrome_folder.as_deref(), Some("Profile 1"));
        assert_eq!(profile.synced_ms, Some(3));
        assert!(profile.picture.is_some());
    }

    #[test]
    fn reads_the_row_the_single_profile_browser_wrote() {
        let dir = std::env::temp_dir().join(format!("exec-legacy-{}", uuid::Uuid::new_v4()));
        assert!(
            read_imported(&dir).unwrap().is_none(),
            "no file, nothing read"
        );
        let store = BrowserStore::open(&dir.join("browser.sqlite")).unwrap();
        store
            .with(|c| {
                c.execute(
                    "INSERT INTO imported_profile (id, browser, name, email, picture, imported_ms)
                     VALUES (1, 'Google Chrome', 'Ada', NULL, NULL, 9)",
                    [],
                )
            })
            .unwrap();
        drop(store);

        let imported = read_imported(&dir).unwrap().unwrap();

        assert_eq!((imported.name.as_str(), imported.imported_ms), ("Ada", 9));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
