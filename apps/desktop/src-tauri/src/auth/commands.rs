use super::*;

#[tauri::command]
pub async fn clerk_oauth_callback_url(
    service: tauri::State<'_, Arc<AuthService>>,
) -> Result<&'static str, crate::reliability::ServiceError> {
    if crate::qa::enabled() {
        return Err(crate::reliability::ServiceError::new(
            "auth_qa_unavailable",
            "Sign-in requires a dedicated QA account and backend.",
            false,
        ));
    }
    let service = service.inner().clone();
    client_commands::blocking_auth(move || {
        service.begin_oauth()?;
        Ok(browser::callback_url())
    })
    .await
}

#[tauri::command]
pub fn take_clerk_oauth_callback(
    service: tauri::State<'_, Arc<AuthService>>,
) -> Result<Option<String>, String> {
    service.take_oauth_callback()
}

/// One synchronization of the webview's current Clerk session to native state.
///
/// Grouped into a struct so the opaque bearer and public user snapshot arrive
/// atomically. The active Workspace is extracted from the bearer itself.
#[derive(Deserialize)]
pub struct ClerkSessionSync {
    pub auth_epoch: u64,
    pub token: String,
    pub expires_at: i64,
    pub user: PublicUser,
}

#[tauri::command(rename_all = "snake_case")]
pub async fn sync_clerk_session(
    app: AppHandle,
    window: tauri::WebviewWindow,
    service: tauri::State<'_, Arc<AuthService>>,
    bridge_slot: tauri::State<'_, Arc<crate::BridgeSlot>>,
    session: ClerkSessionSync,
) -> Result<(), crate::reliability::ServiceError> {
    let service = service.inner().clone();
    let bridge_slot = bridge_slot.inner().clone();
    let initiator = window.label().to_string();
    client_commands::blocking_auth(move || {
        let app_handle = app.clone();
        session_sync::sync_session_with(
            &service,
            bridge_slot.as_ref(),
            session,
            |principal| {
                if let Some(supervisor) =
                    app_handle.try_state::<Arc<crate::daemon_supervisor::DaemonSupervisor>>()
                {
                    supervisor
                        .publish_principal(principal)
                        .map_err(|_| "auth_storage_save".to_string())
                } else {
                    Err("auth_unavailable".into())
                }
            },
            |outcome| {
                if outcome.became_signed_in {
                    // Each window runs its own Clerk instance over one shared native client.
                    // The other windows reload to reflect this session, so the Console renders
                    // Home instead of the signed-out placeholder. The initiating window already
                    // shows it, and reloading it would restart a visible loading screen.
                    for label in other_windows(&initiator) {
                        let _ = app.emit_to(label, crate::ipc::EV_AUTH_SESSION_CHANGED, ());
                    }
                    crate::show_exec_console_window(&app, None, true);
                    if let Some(auth) = app.get_webview_window("auth") {
                        let _ = auth.hide();
                    }
                } else if outcome.previous_user_id.as_deref() == Some(outcome.user_id.as_str())
                    && outcome.previous_organization_id != outcome.active_organization_id
                {
                    // The bearer changed its Workspace claim. Every Console must re-run its
                    // gate before it can issue a workspace-scoped command.
                    let _ = app.emit(crate::ipc::EV_AUTH_WORKSPACE_CHANGED, ());
                }
            },
        )
    })
    .await
}

/// Windows that must reload when `initiator` signs in.
fn other_windows(initiator: &str) -> impl Iterator<Item = &'static str> + '_ {
    ["console", "auth"]
        .into_iter()
        .filter(move |label| *label != initiator)
}

#[cfg(test)]
mod tests {
    use super::other_windows;

    #[test]
    fn sign_in_never_reloads_the_window_that_initiated_it() {
        assert_eq!(other_windows("console").collect::<Vec<_>>(), ["auth"]);
        assert_eq!(other_windows("auth").collect::<Vec<_>>(), ["console"]);
    }
}
