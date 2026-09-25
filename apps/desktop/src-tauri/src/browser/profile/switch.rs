//! Choosing the profile the browser uses.
//!
//! ```text
//!   open next profile ─▶ save it as in use ─▶ swap
//!   new tabs ──────────▶ open on it
//!   an open tab ───────▶ keeps its page's profile until reloaded (browser_reload)
//! ```
//!
//! The next profile is opened before anything changes, and saved before it is
//! used, so a failure leaves the old profile fully in use.

use tauri::AppHandle;

use super::active::ActiveProfile;
use super::commands::{notify_changed, PROFILE_REMOVED};
use super::{registry, BrowserProfile, Changes};

/// Use profile `id` for the browser. A no-op if it is already in use.
pub(crate) fn switch_to(
    app: &AppHandle,
    profiles: &BrowserProfile,
    changes: &Changes<'_>,
    id: &str,
) -> Result<(), String> {
    if profiles.active().id() == id {
        return Ok(());
    }
    let registry = profiles.registry()?;
    registry
        .with(|c| registry::get(c, id))?
        .ok_or(PROFILE_REMOVED)?;
    let next = ActiveProfile::open(profiles.dir(), id)?;
    registry.with(|c| registry::set_active(c, id))?;
    profiles.replace_active(changes, next);
    notify_changed(app);
    Ok(())
}
