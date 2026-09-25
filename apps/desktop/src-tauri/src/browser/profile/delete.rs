//! Removing a profile and everything it kept.
//!
//! ```text
//!   mark deleting (it leaves the list) ─▶ Keychain secrets ─▶ WebKit data store
//!        ─▶ its files ─▶ its row
//! ```
//!
//! Each step needs the one before it done: the data file is how its Keychain
//! secrets are found, and the row is how an unfinished removal is found. A
//! step that fails stops the rest, and the removal is finished at next launch.
//! The profile in use is never removed, so none of its pages hold its store.

use std::path::Path;
use std::time::Duration;

use tauri::AppHandle;

use super::commands::{notify_changed, PROFILE_REMOVED};
use super::registry::{self, data_store_id, store_path, DEFAULT_PROFILE_ID};
use super::store::BrowserStore;
use super::{BrowserProfile, Changes};
use crate::browser::passwords::vault;

/// WebKit removes a store in well under a second; this only bounds a stuck one.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const STORE_REMOVAL_TIMEOUT: Duration = Duration::from_secs(20);

/// Remove profile `id`, which must not be the one in use.
pub(crate) fn delete(
    app: &AppHandle,
    profiles: &BrowserProfile,
    _changes: &Changes<'_>,
    id: &str,
) -> Result<(), String> {
    if profiles.active().id() == id {
        return Err("Switch to another profile before you remove this one.".to_owned());
    }
    let registry = profiles.registry()?;
    registry
        .with(|c| registry::get(c, id))?
        .ok_or(PROFILE_REMOVED)?;
    registry.with(|c| registry::mark_deleting(c, id))?;
    notify_changed(app);
    if let Err(error) = purge(app, profiles.dir(), registry, id) {
        // It is already out of the list; the rest is finished at next launch.
        eprintln!("[browser] removing a profile's data will finish later: {error}");
    }
    Ok(())
}

/// Finish removals an earlier run left unfinished. Runs on its own thread.
pub(crate) fn resume_removals(app: AppHandle) {
    let spawned = std::thread::Builder::new()
        .name("browser-profile-removal".to_owned())
        .spawn(move || {
            let Some(profiles) = tauri::Manager::try_state::<BrowserProfile>(&app) else {
                return;
            };
            let Ok(registry) = profiles.registry() else {
                return;
            };
            let _changes = profiles.begin_changes();
            let pending = registry.with(|c| registry::deleting(c)).unwrap_or_default();
            for id in pending {
                if let Err(error) = purge(&app, profiles.dir(), registry, &id) {
                    eprintln!("[browser] removing a profile's data will finish later: {error}");
                }
            }
        });
    if let Err(error) = spawned {
        eprintln!("[browser] unfinished profile removals wait for next launch: {error}");
    }
}

fn purge(app: &AppHandle, dir: &Path, registry: &BrowserStore, id: &str) -> Result<(), String> {
    if let (Some(path), Some(data_store)) = (store_path(dir, id), data_store_id(id)) {
        if path.is_file() {
            vault::purge_all(&BrowserStore::open(&path)?)?;
        }
        remove_web_data(app, data_store)?;
        remove_files(dir, id, &path)?;
    }
    registry.with(|c| registry::remove(c, id))
}

/// The first profile's file sits beside the registry; later ones own a folder.
fn remove_files(dir: &Path, id: &str, store: &Path) -> Result<(), String> {
    let gone = |result: std::io::Result<()>| match result {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error.to_string()),
        _ => Ok(()),
    };
    if id == DEFAULT_PROFILE_ID {
        for suffix in ["", "-wal", "-shm"] {
            let mut name = store.as_os_str().to_owned();
            name.push(suffix);
            gone(std::fs::remove_file(name))?;
        }
        return Ok(());
    }
    match store.parent() {
        Some(folder) if folder.starts_with(dir) && folder != dir => {
            gone(std::fs::remove_dir_all(folder))
        }
        _ => Ok(()),
    }
}

#[cfg(target_os = "macos")]
fn remove_web_data(app: &AppHandle, data_store: [u8; 16]) -> Result<(), String> {
    use block2::RcBlock;
    use objc2::MainThreadMarker;
    use objc2_foundation::{NSError, NSUUID};
    use objc2_web_kit::WKWebsiteDataStore;

    // Before macOS 14 every profile shares the one store; nothing is its own.
    if !super::separate_profiles_supported() {
        return Ok(());
    }
    crate::browser::main_thread::on_main_and_wait(
        app,
        STORE_REMOVAL_TIMEOUT,
        "Removing the profile's site data took too long.",
        move |done| {
            let Some(mtm) = MainThreadMarker::new() else {
                return;
            };
            let identifier = NSUUID::from_bytes(data_store);
            let finished = RcBlock::new(move |error: *mut NSError| {
                // SAFETY: WebKit passes a valid error or null for this call.
                let failure =
                    unsafe { error.as_ref() }.map(|e| e.localizedDescription().to_string());
                let _ = done.try_send(failure);
            });
            // SAFETY: a main-thread WebKit call with objects it retains.
            unsafe {
                WKWebsiteDataStore::removeDataStoreForIdentifier_completionHandler(
                    &identifier,
                    &finished,
                    mtm,
                );
            }
        },
    )?
    .map_or(Ok(()), |failure| {
        Err(format!(
            "the profile's site data is still in use: {failure}"
        ))
    })
}

#[cfg(not(target_os = "macos"))]
fn remove_web_data(_app: &AppHandle, _data_store: [u8; 16]) -> Result<(), String> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn removing_files_stays_inside_the_profile() {
        let dir = std::env::temp_dir().join(format!("exec-remove-{}", uuid::Uuid::new_v4()));
        let id = registry::new_profile_id();
        let later = store_path(&dir, &id).unwrap();
        let first = store_path(&dir, DEFAULT_PROFILE_ID).unwrap();
        let keep = dir.join("profiles.sqlite");
        std::fs::create_dir_all(later.parent().unwrap()).unwrap();
        for file in [&later, &first, &keep] {
            std::fs::write(file, b"x").unwrap();
        }
        std::fs::write(dir.join("browser.sqlite-wal"), b"x").unwrap();

        remove_files(&dir, &id, &later).unwrap();
        remove_files(&dir, DEFAULT_PROFILE_ID, &first).unwrap();
        remove_files(&dir, DEFAULT_PROFILE_ID, &first).unwrap();

        assert!(!later.parent().unwrap().exists());
        assert!(!first.exists() && !dir.join("browser.sqlite-wal").exists());
        assert!(keep.exists(), "the registry and other files are untouched");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
