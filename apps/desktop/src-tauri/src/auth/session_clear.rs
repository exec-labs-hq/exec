//! Explicit signout revokes the persisted account even before Console restored its session.
use super::AuthService;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager};

fn clear_with(
    clear: impl FnOnce() -> Result<bool, String>,
    publish: impl FnOnce() -> Result<(), String>,
    cleanup: impl FnOnce(bool, bool),
) -> Result<(), String> {
    let cleared = clear();
    // Publication still attempts revocation if clearing native memory failed.
    // The native supervisor fences the account before consulting its client.
    let published = publish();
    cleanup(
        cleared.as_ref().copied().unwrap_or(false),
        cleared.is_ok() && published.is_ok(),
    );
    cleared?;
    published
}

#[tauri::command(rename_all = "snake_case")]
pub async fn clear_clerk_session(
    app: AppHandle,
    service: tauri::State<'_, Arc<AuthService>>,
    bridge_slot: tauri::State<'_, Arc<crate::BridgeSlot>>,
    auth_epoch: u64,
    expected_user_id: Option<String>,
) -> Result<(), crate::reliability::ServiceError> {
    run_clear(
        app,
        service.inner().clone(),
        bridge_slot.inner().clone(),
        ClearRequest::Mirror {
            epoch: auth_epoch,
            expected_user_id,
        },
    )
    .await
    .map(|_| ())
}

/// Explicit local sign-out fences requests and revokes both persisted stores
/// before the renderer attempts provider logout.
#[tauri::command(rename_all = "snake_case")]
pub async fn sign_out_clerk(
    app: AppHandle,
    service: tauri::State<'_, Arc<AuthService>>,
    bridge_slot: tauri::State<'_, Arc<crate::BridgeSlot>>,
    publishable_key: String,
) -> Result<u64, crate::reliability::ServiceError> {
    tracing::info!(target: "auth", "sign-out requested");
    super::client_commands::host(&service, &publishable_key)
        .map_err(|code| super::client_commands::storage_error(&code))?;
    run_clear(
        app,
        service.inner().clone(),
        bridge_slot.inner().clone(),
        ClearRequest::BeginLogout,
    )
    .await
}

use super::clear_policy::{admits, complete_clear, ClearRequest};

#[tauri::command(rename_all = "snake_case")]
pub async fn finish_clerk_sign_out(
    app: AppHandle,
    service: tauri::State<'_, Arc<AuthService>>,
    bridge_slot: tauri::State<'_, Arc<crate::BridgeSlot>>,
    auth_epoch: u64,
) -> Result<(), crate::reliability::ServiceError> {
    run_clear(
        app,
        service.inner().clone(),
        bridge_slot.inner().clone(),
        ClearRequest::FinishLogout { epoch: auth_epoch },
    )
    .await
    .map(|_| ())
}

async fn run_clear(
    app: AppHandle,
    service: Arc<AuthService>,
    bridge_slot: Arc<crate::BridgeSlot>,
    request: ClearRequest,
) -> Result<u64, crate::reliability::ServiceError> {
    // The sign-in window is built and shown after the transition lock is released, gated by epoch.
    let reveal_epoch = Arc::new(AtomicU64::new(0));
    let reveal_after = reveal_epoch.clone();
    let reveal_app = app.clone();
    let result = super::client_commands::blocking_auth(move || {
        let _guard = service
            .transition_lock
            .lock()
            .map_err(|_| "auth_unavailable")?;
        let explicit = matches!(request, ClearRequest::BeginLogout);
        let finishing = matches!(request, ClearRequest::FinishLogout { .. });
        if !admits(&service, &request) {
            return Ok(service.transition_epoch());
        }
        clear_with(
            || {
                // A cold signed-out renderer must revoke background authority,
                // but must not invalidate another window's new login attempt.
                if explicit || finishing || service.current_user_id().is_some() {
                    service.clear_locked()
                } else {
                    Ok(false)
                }
            },
            || {
                let published = app
                    .try_state::<Arc<crate::daemon_supervisor::DaemonSupervisor>>()
                    .ok_or_else(|| "auth_unavailable".to_string())
                    .and_then(|supervisor| {
                        supervisor
                            .publish_principal(None)
                            .map_err(|_| "auth_storage_delete".to_string())
                    });
                // Try credential cleanup even when account publication failed.
                let credential = if explicit {
                    service.clear_client_credential_locked()
                } else {
                    Ok(())
                };
                published.and(credential)
            },
            |was_signed_in, successful| {
                crate::screen_grant::clear_all(&app);
                crate::voice_settings::lock_voice_for_app(&app);
                crate::fs::commands::dialog::clear_picked_folders();
                if let Some(bridge) = bridge_slot.get("clear_clerk_session") {
                    bridge.clear_auth();
                }
                let notify = complete_clear(&service, &request, was_signed_in, successful);
                if notify {
                    let _ = app.emit(crate::ipc::EV_AUTH_SESSION_CHANGED, ());
                    reveal_after.store(service.transition_epoch(), Ordering::Release);
                }
            },
        )?;
        Ok(service.transition_epoch())
    })
    .await;
    let expected_epoch = reveal_epoch.load(Ordering::Acquire);
    if expected_epoch != 0 {
        show_signed_out_window(reveal_app, expected_epoch).await;
    }
    result
}

/// Builds the sign-in window hidden, shows it, and only then hides the Console under `LIFETIME`
/// if `expected_epoch` still owns the signed-out state.
async fn show_signed_out_window(app: AppHandle, expected_epoch: u64) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        super::window::reveal_signed_out_for_epoch(&app, expected_epoch, true);
    })
    .await;
}
#[cfg(test)]
mod tests {
    use super::{clear_with, complete_clear, AuthService, ClearRequest};
    use std::cell::{Cell, RefCell};
    #[test]
    fn cold_explicit_signout_revokes_the_persisted_account_even_with_no_memory_session() {
        let persisted = Cell::new(true);
        clear_with(
            || Ok(false),
            || {
                persisted.set(false);
                Ok(())
            },
            |_, _| {},
        )
        .unwrap();
        assert!(
            !persisted.get(),
            "cold explicit signout must still revoke persisted authority"
        );
    }
    #[test]
    fn a_native_memory_clear_failure_still_attempts_revocation_and_cleanup() {
        let revoked = Cell::new(false);
        let cleaned = Cell::new(false);
        let result = clear_with(
            || Err("auth_unavailable".into()),
            || {
                revoked.set(true);
                Ok(())
            },
            |_, _| cleaned.set(true),
        );
        assert_eq!(result, Err("auth_unavailable".into()));
        assert!(revoked.get() && cleaned.get());
    }
    #[test]
    fn signout_publication_failure_is_propagated_after_cleanup() {
        let order = RefCell::new(Vec::new());
        let result = clear_with(
            || {
                order.borrow_mut().push("clear");
                Ok(true)
            },
            || {
                order.borrow_mut().push("publish");
                Err("auth_unavailable".into())
            },
            |_, _| order.borrow_mut().push("cleanup"),
        );
        assert_eq!(result, Err("auth_unavailable".into()));
        assert_eq!(*order.borrow(), vec!["clear", "publish", "cleanup"]);
    }

    #[test]
    fn failed_logout_finish_keeps_ordinary_auth_work_fenced() {
        let service = AuthService::new();
        service
            .logout_pending
            .store(true, super::super::Ordering::Release);
        let request = ClearRequest::FinishLogout {
            epoch: service.transition_epoch(),
        };
        let notified = Cell::new(false);
        let result = clear_with(
            || Ok(false),
            || Err("auth_storage_delete".into()),
            |was_signed_in, successful| {
                notified.set(complete_clear(
                    &service,
                    &request,
                    was_signed_in,
                    successful,
                ))
            },
        );
        assert_eq!(result, Err("auth_storage_delete".into()));
        assert!(
            !notified.get(),
            "failed finish must leave its recovery UI visible"
        );
        assert_eq!(
            service.require_auth_work(service.transition_epoch(), false),
            Err("auth_logout_pending".into())
        );
    }

    #[test]
    fn completed_logout_finish_releases_auth_work_and_notifies() {
        let service = AuthService::new();
        service
            .logout_pending
            .store(true, super::super::Ordering::Release);
        let request = ClearRequest::FinishLogout {
            epoch: service.transition_epoch(),
        };
        let notified = Cell::new(false);
        clear_with(
            || Ok(false),
            || Ok(()),
            |was_signed_in, successful| {
                notified.set(complete_clear(
                    &service,
                    &request,
                    was_signed_in,
                    successful,
                ))
            },
        )
        .unwrap();
        assert!(notified.get());
        assert_eq!(
            service.require_auth_work(service.transition_epoch(), false),
            Ok(())
        );
    }
}
