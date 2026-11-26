use super::*;
use crate::ui_webview::CallerWebview;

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
    webview: CallerWebview,
    service: tauri::State<'_, Arc<AuthService>>,
    bridge_slot: tauri::State<'_, Arc<crate::BridgeSlot>>,
    session: ClerkSessionSync,
) -> Result<ClerkSessionReceipt, crate::reliability::ServiceError> {
    if !crate::ui_webview::is_primary(&webview) {
        return Err(crate::reliability::ServiceError::new(
            "forbidden",
            "This action is unavailable here.",
            false,
        ));
    }
    let service = service.inner().clone();
    let bridge_slot = bridge_slot.inner().clone();
    let initiator = webview.label().to_string();
    // The sign-in window retires after the transition lock is released and the Console is visible.
    let retire_auth = Arc::new(AtomicBool::new(false));
    let retire_flag = retire_auth.clone();
    let retire_app = app.clone();
    let result = client_commands::blocking_auth(move || {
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
                let notification = session_notification(&outcome);
                tracing::info!(target: "auth", ?notification, "session synchronized");
                match notification {
                    SessionNotification::OtherWindows => {
                        // Each window runs its own Clerk instance over one shared native client.
                        // The other windows reload to reflect this session, so the Console renders
                        // Home instead of the signed-out placeholder. The initiating window already
                        // shows it, and reloading it would restart a visible loading screen.
                        for label in other_windows(&initiator) {
                            let _ = app.emit_to(label, crate::ipc::EV_AUTH_SESSION_CHANGED, ());
                        }
                    }
                    SessionNotification::AllWindows => {
                        // The initiating window also owns state from the previous account.
                        let _ = app.emit(crate::ipc::EV_AUTH_SESSION_CHANGED, ());
                    }
                    SessionNotification::Workspace => {
                        // The bearer changed its Workspace claim. Every Console must re-run its
                        // gate before it can issue a workspace-scoped command.
                        let _ = app.emit(crate::ipc::EV_AUTH_WORKSPACE_CHANGED, ());
                    }
                    SessionNotification::None => {}
                }
                if notification.opens_console() {
                    crate::show_exec_console_window(&app, None, true);
                    retire_flag.store(true, Ordering::Release);
                }
            },
        )
    })
    .await;
    if let Ok(receipt) = &result {
        let auth_visible = retire_app
            .get_window(window::LABEL)
            .is_some_and(|win| win.is_visible().unwrap_or(false));
        if retire_auth.load(Ordering::Acquire) || auth_visible {
            let expected_epoch = receipt.auth_epoch;
            let _ = tauri::async_runtime::spawn_blocking(move || {
                window::retire_for_epoch(&retire_app, expected_epoch);
            })
            .await;
        }
    }
    result
}

#[derive(Debug, PartialEq)]
enum SessionNotification {
    OtherWindows,
    AllWindows,
    Workspace,
    None,
}

impl SessionNotification {
    fn opens_console(&self) -> bool {
        matches!(self, Self::OtherWindows | Self::AllWindows)
    }
}

fn session_notification(outcome: &session_sync::CommitOutcome) -> SessionNotification {
    if outcome.became_signed_in {
        SessionNotification::OtherWindows
    } else if outcome.previous_user_id.as_deref() != Some(outcome.user_id.as_str()) {
        SessionNotification::AllWindows
    } else if outcome.previous_organization_id != outcome.active_organization_id {
        SessionNotification::Workspace
    } else {
        SessionNotification::None
    }
}

/// Windows that must reload when `initiator` signs in.
fn other_windows(initiator: &str) -> impl Iterator<Item = &'static str> + '_ {
    ["console", "auth"]
        .into_iter()
        .filter(move |label| *label != initiator)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sign_in_never_reloads_the_window_that_initiated_it() {
        assert_eq!(other_windows("console").collect::<Vec<_>>(), ["auth"]);
        assert_eq!(other_windows("auth").collect::<Vec<_>>(), ["console"]);
    }

    #[test]
    fn account_switch_reloads_all_windows_including_the_initiator() {
        let outcome = session_sync::CommitOutcome {
            generation: 2,
            became_signed_in: false,
            token: String::new(),
            expires_at: 0,
            user_id: "user_2".into(),
            previous_user_id: Some("user_1".into()),
            previous_organization_id: Some("org_1".into()),
            active_organization_id: Some("org_1".into()),
        };
        assert_eq!(
            session_notification(&outcome),
            SessionNotification::AllWindows
        );
        assert!(session_notification(&outcome).opens_console());
    }

    #[test]
    fn sign_in_workspace_changes_and_refreshes_keep_their_existing_notification_policy() {
        let mut outcome = session_sync::CommitOutcome {
            generation: 1,
            became_signed_in: true,
            token: String::new(),
            expires_at: 0,
            user_id: "user_1".into(),
            previous_user_id: None,
            previous_organization_id: None,
            active_organization_id: Some("org_1".into()),
        };
        assert_eq!(
            session_notification(&outcome),
            SessionNotification::OtherWindows
        );
        assert!(session_notification(&outcome).opens_console());
        outcome.became_signed_in = false;
        outcome.previous_user_id = Some("user_1".into());
        assert_eq!(
            session_notification(&outcome),
            SessionNotification::Workspace
        );
        assert!(!session_notification(&outcome).opens_console());
        outcome.previous_organization_id = Some("org_1".into());
        assert_eq!(session_notification(&outcome), SessionNotification::None);
        assert!(!session_notification(&outcome).opens_console());
    }
}
