//! One agent chat's browser-tab ownership ledger.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, MutexGuard};

/// One agent tab: its webview label and the lock its calls take turns on.
#[derive(Clone)]
pub(super) struct AgentTab {
    pub(super) label: String,
    turn: Arc<Mutex<()>>,
    /// Reserved while its page is being created, so no prune drops it early.
    pub(super) opening: bool,
}

impl AgentTab {
    pub(super) fn opening(label: &str) -> Self {
        Self {
            label: label.to_owned(),
            turn: Arc::new(Mutex::new(())),
            opening: true,
        }
    }

    /// Wait for this tab's earlier calls to finish. A poisoned lock only
    /// means an earlier call panicked; it guards no data, so the next proceeds.
    pub(super) fn take_turn(&self) -> MutexGuard<'_, ()> {
        self.turn
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

#[derive(Default)]
pub(super) struct Session {
    pub(super) next: u32,
    pub(super) tabs: BTreeMap<u32, AgentTab>,
}

impl Session {
    /// Drop tabs whose page is gone. A tab still opening has no page yet.
    pub(super) fn prune(&mut self, is_open: &impl Fn(&str) -> bool) {
        self.tabs
            .retain(|_, tab| tab.opening || is_open(&tab.label));
    }
}
