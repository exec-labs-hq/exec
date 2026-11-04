//! Who may read, drive or show a Task page: only the account it was captured for.
//!
//! A browser command used to need only a known label. A renderer that kept account A's label across
//! a switch to account B could still read A's page (URL, title, DOM) or move and show it. Pages
//! captured for a Personal Task now carry an `AccountFence`: the auth transition epoch at capture
//! plus a handle to read it. The fence is one atomic load, so a WebKit callback may check it without
//! touching Auth, the database or the daemon. Any sign-in, sign-out or switch bumps the epoch, so an
//! A, B, A sequence stays fenced: an old page never comes back to life.
//!
//! The fence is tied to the account, never to the agent session or its tool permit, so a page the
//! person keeps after the agent ends stays theirs. Project and other ownerless pages have no fence
//! and behave as before. Internal cleanup (close, release, reclaim, retry) deliberately does not use
//! this gate, so old account pages can always be hidden and closed.

use std::sync::Arc;

use super::BrowserState;

const GONE: &str = "That browser tab is no longer open.";

/// The account state a page was captured under.
#[derive(Clone)]
pub(crate) struct AccountFence {
    epoch: u64,
    now: Arc<dyn Fn() -> u64 + Send + Sync>,
}

impl AccountFence {
    pub(crate) fn new(epoch: u64, now: Arc<dyn Fn() -> u64 + Send + Sync>) -> Self {
        Self { epoch, now }
    }

    /// The current auth epoch, from the managed `AuthService`. Read it before any authorization it
    /// accompanies, so a transition in between leaves the fence already closed.
    pub(crate) fn capture(app: &tauri::AppHandle) -> Option<Self> {
        use tauri::Manager;
        let auth = app
            .try_state::<Arc<crate::auth::AuthService>>()?
            .inner()
            .clone();
        super::account_watch::ensure_started(app, &auth);
        let epoch = auth.transition_epoch();
        Some(Self::new(epoch, Arc::new(move || auth.transition_epoch())))
    }

    /// One atomic load. Safe on any thread, including a WebKit callback.
    pub(crate) fn live(&self) -> bool {
        (self.now)() == self.epoch
    }
}

impl std::fmt::Debug for AccountFence {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("AccountFence")
    }
}

impl BrowserState {
    /// Whether the page behind `label` still belongs to the current account. Ownerless pages always do.
    pub(crate) fn account_live(&self, label: &str) -> bool {
        let Ok(owners) = self.owners.lock() else {
            return false;
        };
        owners
            .get(label)
            .and_then(|page| page.fence.as_ref())
            .is_none_or(AccountFence::live)
    }

    /// The gate every person-driven command passes. A refused label looks exactly like a closed tab.
    pub(crate) fn check_access(&self, label: &str) -> Result<(), String> {
        if self.account_live(label) {
            Ok(())
        } else {
            Err(GONE.to_owned())
        }
    }

    /// Pages of an account that is no longer current, for internal hiding and reclamation.
    pub(crate) fn stale_account_labels(&self) -> Vec<String> {
        let Ok(owners) = self.owners.lock() else {
            return Vec::new();
        };
        owners
            .iter()
            .filter(|(_, page)| page.fence.as_ref().is_some_and(|fence| !fence.live()))
            .map(|(label, _)| label.clone())
            .collect()
    }
}

#[cfg(test)]
#[path = "access_tests.rs"]
mod tests;
