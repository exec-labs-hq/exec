//! The profile in use: its data file, history writer, and password prompts.
//!
//! Work that outlives a moment (a queued visit, a pending "Save password?")
//! holds an `Arc` of the profile it began in, so it can only ever land there.
//! Switching drops the old profile once that work is done: its history writer
//! drains and stops, and its prompts are wiped with it.

use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard};

use super::registry::{data_store_id, store_path};
use super::store::BrowserStore;
use crate::browser::history::recorder::HistoryRecorder;
use crate::browser::passwords::offers::PasswordTabs;

pub(crate) struct ActiveProfile {
    id: String,
    data_store: [u8; 16],
    store: Option<Arc<BrowserStore>>,
    recorder: Option<HistoryRecorder>,
    passwords: Mutex<PasswordTabs>,
}

impl ActiveProfile {
    /// Open profile `id` under the browser folder. Only an id Exec never
    /// mints fails; a data file that cannot be opened leaves history and
    /// passwords off, so browsing never depends on it.
    pub(crate) fn open(browser_dir: &Path, id: &str) -> Result<Self, String> {
        let (Some(path), Some(data_store)) = (store_path(browser_dir, id), data_store_id(id))
        else {
            return Err("That profile is not available.".to_owned());
        };
        let store = match BrowserStore::open(&path) {
            Ok(store) => Some(Arc::new(store)),
            Err(_error) => {
                tracing::warn!(target: "browser", "history and passwords are off");
                None
            }
        };
        let recorder = store.clone().and_then(HistoryRecorder::start);
        Ok(Self {
            id: id.to_owned(),
            data_store,
            store,
            recorder,
            passwords: Mutex::new(PasswordTabs::default()),
        })
    }

    pub(crate) fn id(&self) -> &str {
        &self.id
    }

    /// The WebKit data store holding this profile's cookies and site data.
    pub(crate) fn data_store(&self) -> [u8; 16] {
        self.data_store
    }

    pub(crate) fn store(&self) -> Result<Arc<BrowserStore>, String> {
        self.store
            .clone()
            .ok_or_else(|| "Browser history and passwords are unavailable.".to_owned())
    }

    pub(crate) fn recorder(&self) -> Option<&HistoryRecorder> {
        self.recorder.as_ref()
    }

    /// The password prompt state. It holds no I/O, so a poisoned lock only
    /// means a panic mid-update of plain data; it is recovered, not fatal.
    pub(crate) fn passwords(&self) -> MutexGuard<'_, PasswordTabs> {
        self.passwords
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}
