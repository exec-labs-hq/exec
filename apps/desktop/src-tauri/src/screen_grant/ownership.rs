//! The account and the exact conversation a permission to look at the screen was given to.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Manager};

use crate::auth::AuthService;
use crate::daemon_supervisor::DaemonSupervisor;

pub(super) const UNAVAILABLE: &str = "This conversation is no longer available.";
static ACCOUNT_WATCH_STARTED: AtomicBool = AtomicBool::new(false);

fn ensure_account_watch(app: &AppHandle, auth: &Arc<AuthService>) {
    if ACCOUNT_WATCH_STARTED.swap(true, Ordering::AcqRel) {
        return;
    }
    let (app, auth) = (app.clone(), auth.clone());
    tauri::async_runtime::spawn(async move {
        let mut changes = auth.subscribe_session_changes();
        while changes.changed().await.is_ok() {
            super::clear_all(&app);
        }
    });
}

/// The signed-in account at the moment a permission was given. A permission outlives neither the
/// sign-out nor a change of account, so it is checked against the account that is signed in now.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Owner {
    pub user_id: String,
    pub epoch: u64,
}

impl Owner {
    pub fn current(&self, app: &AppHandle) -> bool {
        app.try_state::<Arc<AuthService>>().is_some_and(|auth| {
            auth.current_user_id().as_deref() == Some(self.user_id.as_str())
                && auth.transition_epoch() == self.epoch
        })
    }
}

/// The owner for `conversation_id`, once the daemon confirms the conversation exists for the account
/// that is signed in now.
pub(super) async fn resolve(app: &AppHandle, conversation_id: &str) -> Result<Owner, String> {
    let auth = app.try_state::<Arc<AuthService>>().ok_or(UNAVAILABLE)?;
    ensure_account_watch(app, auth.inner());
    let owner = Owner {
        user_id: auth.current_user_id().ok_or(UNAVAILABLE)?,
        epoch: auth.transition_epoch(),
    };
    let id = conversation_id;
    if id.trim() != id || id.is_empty() || id.len() > 128 || id.chars().any(char::is_control) {
        return Err(UNAVAILABLE.into());
    }
    let supervisor = app
        .try_state::<Arc<DaemonSupervisor>>()
        .ok_or(UNAVAILABLE)?
        .inner()
        .clone();
    let payload = serde_json::json!({ "conversation_id": id });
    let result = tauri::async_runtime::spawn_blocking(move || {
        supervisor.call("harness_conversation_open".into(), payload)
    })
    .await
    .map_err(|_| UNAVAILABLE)?
    .map_err(|_| UNAVAILABLE)?;
    if result["binding"]["id"].as_str() != Some(id) || !owner.current(app) {
        return Err(UNAVAILABLE.into());
    }
    Ok(owner)
}
