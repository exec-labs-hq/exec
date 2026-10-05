//! Explicit signout revokes the persisted account even before Console restored its session.
use super::AuthService;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager};

fn clear_with(
    clear: impl FnOnce() -> Result<bool, String>,
    publish: impl FnOnce() -> Result<(), String>,
    cleanup: impl FnOnce(bool),
) -> Result<(), String> {
    let cleared = clear();
    // Publication still attempts revocation if clearing native memory failed.
    // The native supervisor fences the account before consulting its client.
    let published = publish();
    cleanup(cleared.as_ref().copied().unwrap_or(false));
    cleared?;
    published
}

#[tauri::command(rename_all = "snake_case")]
pub fn clear_clerk_session(
    app: AppHandle,
    service: tauri::State<'_, Arc<AuthService>>,
    bridge_slot: tauri::State<'_, Arc<crate::BridgeSlot>>,
) -> Result<(), String> {
    clear_with(
        || service.clear(),
        || {
            app.try_state::<Arc<crate::daemon_supervisor::DaemonSupervisor>>()
                .ok_or_else(|| "auth_unavailable".to_string())?
                .publish_session()
                .map_err(|_| "auth_unavailable".to_string())
        },
        |was_signed_in| {
            if let Some(bridge) = bridge_slot.get("clear_clerk_session") {
                bridge.clear_auth();
            }
            if was_signed_in {
                let _ = app.emit(crate::ipc::EV_AUTH_SESSION_CHANGED, ());
                if let Some(console) = app.get_webview_window("console") {
                    let _ = console.hide();
                }
                if crate::qa::windows_ready() {
                    if let Some(auth) = app.get_webview_window("auth") {
                        let _ = auth.show();
                        if !crate::qa::isolated() {
                            let _ = auth.set_focus();
                        }
                    }
                }
            }
        },
    )
}
#[cfg(test)]
mod tests {
    use super::clear_with;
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
            |_| {},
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
            |_| cleaned.set(true),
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
            |_| order.borrow_mut().push("cleanup"),
        );
        assert_eq!(result, Err("auth_unavailable".into()));
        assert_eq!(*order.borrow(), vec!["clear", "publish", "cleanup"]);
    }
}
