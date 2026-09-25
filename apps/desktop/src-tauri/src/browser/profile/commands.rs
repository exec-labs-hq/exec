//! The `browser_profile*` commands: list, add, switch, and remove profiles.
//! Importing into a profile and syncing one live in `import`.
//!
//! Every command runs on a worker thread, and every change holds the profile
//! change lock for its whole length.

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use super::registry::{self, ProfileRecord};
use super::{blocking, separate_profiles_supported, BrowserProfile};
use crate::browser::history::recorder::now_ms;

/// The profile list changed (added, removed, renamed by a sync, or the one in
/// use changed); windows refetch it.
pub const PROFILES_EVENT: &str = "browser://profiles";

pub(crate) const PROFILE_REMOVED: &str = "That profile was removed.";

/// The profiles, for the toolbar menu and Settings.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserProfiles {
    pub active_id: String,
    pub profiles: Vec<ProfileRecord>,
    /// Whether more profiles can be added (they need macOS 14).
    pub can_add: bool,
}

/// The managed profiles. Managed at setup, before any window can call in.
pub(crate) fn profiles_of(app: &AppHandle) -> Result<tauri::State<'_, BrowserProfile>, String> {
    app.try_state::<BrowserProfile>()
        .ok_or_else(|| "Browser profiles are unavailable right now.".to_owned())
}

/// Let every window know; a missed event only delays a refresh.
pub(crate) fn notify_changed(app: &AppHandle) {
    let _ = app.emit(PROFILES_EVENT, ());
}

#[tauri::command]
pub async fn browser_profiles(app: AppHandle) -> Result<BrowserProfiles, String> {
    blocking(move || {
        let profiles = profiles_of(&app)?;
        let active_id = profiles.active().id().to_owned();
        let listed = profiles.registry()?.with(|c| registry::list(c))?;
        Ok(BrowserProfiles {
            active_id,
            profiles: listed,
            can_add: separate_profiles_supported(),
        })
    })
    .await
}

/// Use another profile: new tabs open on it, open tabs once reloaded.
#[tauri::command]
pub async fn browser_profile_switch(app: AppHandle, id: String) -> Result<(), String> {
    blocking(move || {
        let profiles = profiles_of(&app)?;
        let changes = profiles.begin_changes();
        super::switch_to(&app, &profiles, &changes, &id)
    })
    .await
}

/// Add an empty profile and use it. Returns its id.
#[tauri::command]
pub async fn browser_profile_create(app: AppHandle) -> Result<String, String> {
    blocking(move || {
        if !separate_profiles_supported() {
            return Err("More profiles need macOS 14 or later.".to_owned());
        }
        let profiles = profiles_of(&app)?;
        let changes = profiles.begin_changes();
        let registry = profiles.registry()?;
        let id = registry::new_profile_id();
        registry.with(|c| {
            let name = registry::next_profile_name(&registry::list(c)?);
            registry::insert(
                c,
                &ProfileRecord {
                    id: id.clone(),
                    name,
                    email: None,
                    picture: None,
                    chrome_folder: None,
                    created_ms: now_ms(),
                    synced_ms: None,
                },
            )
        })?;
        notify_changed(&app);
        super::switch_to(&app, &profiles, &changes, &id)?;
        Ok(id)
    })
    .await
}

/// Remove a profile that is not in use, with its sign-ins, history, and
/// saved passwords.
#[tauri::command]
pub async fn browser_profile_delete(app: AppHandle, id: String) -> Result<(), String> {
    blocking(move || {
        let profiles = profiles_of(&app)?;
        let changes = profiles.begin_changes();
        super::delete::delete(&app, &profiles, &changes, &id)
    })
    .await
}
