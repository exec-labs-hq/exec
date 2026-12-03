//! The person's browser profiles: each with its own sign-ins, history, and
//! saved passwords, and one in use at a time. A tab's page keeps the profile
//! it opened with until it is reloaded.
//!
//! One `BrowserProfile` is managed for the app's lifetime. It owns the profile
//! registry and the profile in use. If the registry cannot be opened, the
//! first profile is still used, alone, so browsing never depends on it.
//!
//! ```text
//!   registry (profiles.sqlite) ── which profiles, which is in use, Chrome links
//!   ActiveProfile ─┬─ BrowserStore (its browser.sqlite): history, login index
//!                  ├─ HistoryRecorder ──(bounded queue)──▶ writer thread
//!                  ├─ PasswordTabs (memory, one slot per tab)
//!                  └─ WebKit data store id: every tab's cookies and site data
//!   Keychain: saved passwords, by login id
//! ```
//!
//! Changes to the set of profiles, or to which is in use, are serialized by
//! `begin_changes`, so a switch, an import, a sync, and a removal never
//! interleave. Reads never wait for them.

pub(crate) mod active;
pub(crate) mod commands;
mod delete;
mod legacy;
pub(crate) mod registry;
mod schema;
mod single_flight;
pub(crate) mod store;
mod switch;
pub(crate) mod sync_marks;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, RwLock};

use active::ActiveProfile;
use registry::DEFAULT_PROFILE_ID;
use single_flight::SingleFlight;
use store::BrowserStore;

use crate::browser::import::ImportResult;

pub(crate) use delete::resume_removals;
pub(crate) use switch::switch_to;

const BROWSER_DIR: &str = "browser";
const REGISTRY_FILE: &str = "profiles.sqlite";

pub struct BrowserProfile {
    dir: PathBuf,
    registry: Option<BrowserStore>,
    active: RwLock<Arc<ActiveProfile>>,
    changes: Mutex<()>,
    syncs: SingleFlight<ImportResult>,
}

/// Proof that the caller holds the profile change lock.
pub(crate) struct Changes<'a> {
    _guard: MutexGuard<'a, ()>,
}

impl BrowserProfile {
    /// Open the profiles under the app data folder, on the one last in use.
    /// Never fails: without a registry, the first profile is used alone.
    pub(crate) fn open(data_root: &Path) -> Self {
        let dir = data_root.join(BROWSER_DIR);
        let registry = BrowserStore::open_with(&dir.join(REGISTRY_FILE), registry::migrate)
            .map_err(|_| tracing::warn!(target: "browser", "browser profiles are off"))
            .ok();
        let active_id = registry
            .as_ref()
            .and_then(|registry| {
                registry
                    .with(|c| registry::resolve_active(c, || legacy::default_profile(&dir)))
                    .ok()
            })
            .unwrap_or_else(|| DEFAULT_PROFILE_ID.to_owned());
        let active = ActiveProfile::open(&dir, &active_id)
            .or_else(|_| ActiveProfile::open(&dir, DEFAULT_PROFILE_ID))
            .expect("the default profile id always names a store");
        Self {
            dir,
            registry,
            active: RwLock::new(Arc::new(active)),
            changes: Mutex::new(()),
            syncs: SingleFlight::default(),
        }
    }

    /// The profile in use now.
    pub(crate) fn active(&self) -> Arc<ActiveProfile> {
        self.active
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    /// The profile `id`, only while it is still the one in use. Page events
    /// carry the profile their tab was opened for and are dropped otherwise.
    pub(crate) fn active_if(&self, id: &str) -> Option<Arc<ActiveProfile>> {
        let active = self.active();
        (active.id() == id).then_some(active)
    }

    /// The data file of the profile in use.
    pub(crate) fn store(&self) -> Result<Arc<BrowserStore>, String> {
        self.active().store()
    }

    /// Forget everything held in memory for a closed tab.
    pub(crate) fn forget_tab(&self, label: &str) {
        self.active().passwords().forget(label);
    }

    pub(crate) fn registry(&self) -> Result<&BrowserStore, String> {
        self.registry
            .as_ref()
            .ok_or_else(|| "Browser profiles are unavailable right now.".to_owned())
    }

    pub(crate) fn dir(&self) -> &Path {
        &self.dir
    }

    /// Syncs in flight, one per profile: a sync asked for while one runs
    /// shares its result instead of running again.
    pub(crate) fn syncs(&self) -> &SingleFlight<ImportResult> {
        &self.syncs
    }

    /// Serialize a change to the profiles. Held on a worker thread only.
    pub(crate) fn begin_changes(&self) -> Changes<'_> {
        Changes {
            _guard: self
                .changes
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner()),
        }
    }

    fn replace_active(&self, _changes: &Changes<'_>, next: ActiveProfile) {
        *self
            .active
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Arc::new(next);
    }
}

/// Whether profiles can keep their sign-ins apart: WebKit has separate
/// persistent data stores from macOS 14. Before that there is one profile.
pub(crate) fn separate_profiles_supported() -> bool {
    #[cfg(target_os = "macos")]
    {
        objc2::available!(macos = 14.0)
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

/// Run store or Keychain work on a blocking worker thread, off the main
/// thread and off the async runtime's core threads.
pub(crate) async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|_| "Browser data is unavailable right now. Try again.".to_owned())?
}
