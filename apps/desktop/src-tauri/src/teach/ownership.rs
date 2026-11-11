//! Native account and exact conversation ownership for a transient lesson.
use crate::auth::AuthService;
use crate::daemon_supervisor::DaemonSupervisor;
use std::sync::Arc;
use tauri::{AppHandle, Manager, Webview};

pub(super) const UNAVAILABLE: &str = "This lesson is no longer available.";
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Owner {
    pub user_id: String,
    pub epoch: u64,
    pub grant_key: String,
    pub conversation_id: Option<String>,
}
impl Owner {
    pub fn current(&self, app: &AppHandle) -> bool {
        app.try_state::<Arc<AuthService>>().is_some_and(|auth| {
            auth.current_user_id().as_deref() == Some(self.user_id.as_str())
                && auth.transition_epoch() == self.epoch
        })
    }
}
pub(super) fn viewer(webview: &Webview) -> bool {
    super::view_policy::allows(webview.label(), webview.window().label())
}
pub(super) async fn resolve(
    app: &AppHandle,
    key: String,
    id: Option<String>,
) -> Result<Owner, String> {
    let auth = app.try_state::<Arc<AuthService>>().ok_or(UNAVAILABLE)?;
    let owner = Owner {
        user_id: auth.current_user_id().ok_or(UNAVAILABLE)?,
        epoch: auth.transition_epoch(),
        conversation_id: id.or_else(|| (!key.starts_with("voice-lesson:")).then(|| key.clone())),
        grant_key: key,
    };
    if let Some(id) = &owner.conversation_id {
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
        if result["binding"]["id"].as_str() != Some(id) {
            return Err(UNAVAILABLE.into());
        }
    }
    if !owner.current(app) {
        return Err(UNAVAILABLE.into());
    }
    Ok(owner)
}

pub(super) fn require_active(
    app: &AppHandle,
    state: &super::state::TeachState,
    grant: Option<&str>,
) -> Result<(), String> {
    let owner = state
        .navigation
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .owner()
        .ok_or(UNAVAILABLE)?;
    if !owner.current(app) || grant.is_some_and(|key| key != owner.grant_key) {
        return Err(UNAVAILABLE.into());
    }
    Ok(())
}

/// The app owns this listener for its process lifetime. Token refresh does not retire the owner.
pub(crate) fn install_lifecycle(app: &AppHandle) {
    use tauri::Listener;
    let handle = app.clone();
    app.listen(crate::ipc::EV_AUTH_SESSION_CHANGED, move |_| {
        let handle = handle.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let Some(state) = handle.try_state::<super::state::TeachState>() else {
                return;
            };
            let mut nav = state
                .navigation
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if nav.owner().is_none_or(|owner| owner.current(&handle)) {
                return;
            }
            nav.invalidate();
            state.retire_content();
            for (label, window) in handle.webview_windows() {
                if label.starts_with("teach-") {
                    let _ = window.hide();
                    let _ = window.destroy();
                }
            }
        });
    });
}
