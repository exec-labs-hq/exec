//! Which profile an import lands in, and syncing a profile again.
//!
//! A Chrome profile imports into, in order:
//!
//! ```text
//!   1. the Exec profile already linked to it            (importing again = syncing)
//!   2. the profile in use, if it is linked to none       (the first import fills it)
//!      or profiles cannot be kept apart on this Mac
//!   3. a new profile, named and pictured like it         (a second person, a second profile)
//! ```
//!
//! Syncing reads only what changed in the linked Chrome profile since the
//! last read (`sync_marks`): changed sign-ins replace the copies, new
//! passwords and history are added, and passwords saved in Exec are kept.
//! One sync runs per profile at a time; asking again while it runs shares
//! its result.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use tauri::AppHandle;

use super::{chrome, chrome_key, identity, import_into, ImportRequest, ImportResult, Scope};
use crate::browser::history::recorder::now_ms;
use crate::browser::profile::commands::{notify_changed, profiles_of, PROFILE_REMOVED};
use crate::browser::profile::registry::{self, data_store_id, store_path, Identity, ProfileRecord};
use crate::browser::profile::store::BrowserStore;
use crate::browser::profile::{blocking, separate_profiles_supported, BrowserProfile, Changes};

/// Where one import writes: a profile's data file and WebKit store.
pub(super) struct Target {
    store: Result<Arc<BrowserStore>, String>,
    pub data_store: [u8; 16],
}

impl Target {
    pub(super) fn store(&self) -> Result<Arc<BrowserStore>, String> {
        self.store.clone()
    }
}

/// Profile `id`'s data: the live one when it is in use, so history the tabs
/// are writing and the import share one connection.
pub(super) fn open(profiles: &BrowserProfile, id: &str) -> Result<Target, String> {
    if let Some(active) = profiles.active_if(id) {
        return Ok(Target {
            store: active.store(),
            data_store: active.data_store(),
        });
    }
    let (Some(path), Some(data_store)) = (store_path(profiles.dir(), id), data_store_id(id)) else {
        return Err(PROFILE_REMOVED.to_owned());
    };
    Ok(Target {
        store: BrowserStore::open(&path).map(Arc::new),
        data_store,
    })
}

/// The profile the Chrome profile at `profile_dir` imports into (see above).
pub(super) fn target(
    app: &AppHandle,
    profiles: &BrowserProfile,
    _changes: &Changes<'_>,
    profile_dir: &Path,
) -> Result<String, String> {
    let folder = folder_of(profile_dir)?;
    let registry = profiles.registry()?;
    if let Some(id) = registry.with(|c| registry::by_chrome_folder(c, folder))? {
        return Ok(id);
    }
    let active_id = profiles.active().id().to_owned();
    let active = registry.with(|c| registry::get(c, &active_id))?;
    if active.is_some_and(|active| active.chrome_folder.is_none()) || !separate_profiles_supported()
    {
        return Ok(active_id);
    }
    let who = identity::of_profile_dir(profile_dir);
    let profile = ProfileRecord {
        id: registry::new_profile_id(),
        name: who.name,
        email: who.email,
        picture: who.picture,
        chrome_folder: Some(folder.to_owned()),
        created_ms: now_ms(),
        synced_ms: None,
    };
    registry.with(|c| registry::insert(c, &profile))?;
    notify_changed(app);
    Ok(profile.id)
}

/// Link profile `id` to the Chrome profile at `profile_dir`, take on who it
/// is (a changed name or picture follows), and mark it synced now.
pub(super) fn record_sync(
    app: &AppHandle,
    profiles: &BrowserProfile,
    _changes: &Changes<'_>,
    id: &str,
    profile_dir: &Path,
) -> Result<(), String> {
    let folder = folder_of(profile_dir)?;
    let who = identity::of_profile_dir(profile_dir);
    let identity = Identity {
        name: &who.name,
        email: who.email.as_deref(),
        picture: who.picture.as_deref(),
    };
    profiles
        .registry()?
        .with(|c| registry::record_sync(c, id, folder, &identity, now_ms()))?;
    notify_changed(app);
    Ok(())
}

/// Sync profile `id` from the Chrome profile it is linked to. The profile in
/// use stays in use.
#[tauri::command]
pub async fn browser_profile_sync(app: AppHandle, id: String) -> Result<ImportResult, String> {
    if crate::qa::enabled() {
        return Err("Browser profile sync is unavailable in isolated QA.".into());
    }
    blocking(move || {
        let profiles = profiles_of(&app)?;
        profiles.syncs().run(&id, || sync(&app, &profiles, &id))
    })
    .await
}

fn sync(app: &AppHandle, profiles: &BrowserProfile, id: &str) -> Result<ImportResult, String> {
    let linked = |profiles: &BrowserProfile| -> Result<String, String> {
        profiles
            .registry()?
            .with(|c| registry::get(c, id))?
            .ok_or(PROFILE_REMOVED)?
            .chrome_folder
            .ok_or_else(|| {
                "This profile isn't linked to a Chrome profile. Import one to link it.".to_owned()
            })
    };
    let folder = linked(profiles)?;
    let profile_dir = linked_profile_dir(&folder)?;
    let request = ImportRequest {
        profile_path: profile_dir.to_string_lossy().into_owned(),
        cookies: true,
        passwords: true,
        history: true,
    };
    let key = chrome_key(&request)?;
    let changes = profiles.begin_changes();
    // It may have been removed or relinked while the Keychain was asked.
    if linked(profiles)? != folder {
        return Err(PROFILE_REMOVED.to_owned());
    }
    let result = import_into(
        app,
        profiles,
        id,
        &profile_dir,
        &request,
        key.as_ref(),
        Scope::Changes,
    )?;
    record_sync(app, profiles, &changes, id, &profile_dir)?;
    Ok(result)
}

/// The linked Chrome profile's folder, only if it still is a real one.
fn linked_profile_dir(folder: &str) -> Result<PathBuf, String> {
    let root = chrome::chrome_root().ok_or("Google Chrome is not installed for this account.")?;
    chrome::resolve_profile_dir(&root.join(folder).to_string_lossy())
        .map_err(|_| "The Chrome profile this profile syncs from is gone.".to_owned())
}

pub(super) fn folder_of(profile_dir: &Path) -> Result<&str, String> {
    profile_dir
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| "That browser profile is not available.".to_owned())
}
