use super::session_sync::{sync_session_with, SessionAuthBridge};
use super::*;

struct Bridge;
impl SessionAuthBridge for Bridge {
    fn update_auth(&self, _: String, _: i64, _: u64) {
        panic!("pending logout must never forward credentials");
    }
}

fn pending_service() -> Arc<AuthService> {
    let service = AuthService::new();
    service.logout_pending.store(true, Ordering::Release);
    service
}

#[test]
fn pending_logout_saves_report_cleanup_recovery_even_at_the_current_epoch() {
    let service = pending_service();
    assert_eq!(
        service.save_client_credential(
            "clerk.example",
            "restore".into(),
            service.transition_epoch()
        ),
        Err("auth_logout_pending".into())
    );
}

#[test]
fn pending_logout_session_publication_stops_before_durable_work() {
    let service = pending_service();
    let payload = ClerkSessionSync {
        auth_epoch: service.transition_epoch(),
        token: "header.eyJvcmdfaWQiOiJvcmdfYWNtZSJ9.signature".into(),
        expires_at: Utc::now().timestamp() + 600,
        user: PublicUser {
            id: "user_1".into(),
            email: String::new(),
            email_verified: false,
            display_name: String::new(),
            given_name: String::new(),
            family_name: String::new(),
            avatar_url: String::new(),
        },
    };
    assert_eq!(
        sync_session_with(
            &service,
            &Bridge,
            payload,
            |_| panic!("must not publish"),
            |_| panic!("must not emit")
        ),
        Err("auth_logout_pending".into())
    );
}

#[tokio::test]
async fn pending_logout_admission_never_requests_another_refresh() {
    let service = pending_service();
    assert_eq!(
        refresh::ensure_or_request_refresh_with(&service, 0, Duration::from_millis(1), |_| panic!(
            "must not ask to refresh"
        ))
        .await,
        Err("auth_logout_pending".into())
    );
}

#[test]
fn pending_admission_preserves_scoped_revocation_and_real_stale_fences() {
    let service = pending_service();
    let epoch = service.transition_epoch();
    assert_eq!(service.require_auth_work(epoch, true), Ok(()));
    assert_eq!(
        service.require_auth_work(epoch + 1, true),
        Err("auth_stale".into())
    );
    assert_eq!(service.begin_oauth(), Err("auth_logout_pending".into()));
    assert_eq!(
        service.record_oauth_callback("exec://auth/callback".into()),
        Err("auth_logout_pending".into())
    );
    let error = client_commands::storage_error("auth_logout_pending");
    assert_eq!(error.message, "Finish signing out to continue.");
    assert!(!error.retryable);
    service.logout_pending.store(false, Ordering::Release);
    assert_eq!(
        service.require_auth_work(epoch + 1, false),
        Err("auth_stale".into())
    );
}

#[tokio::test]
async fn oauth_work_preserves_pending_status_across_the_blocking_command_boundary() {
    let service = pending_service();
    let error = client_commands::blocking_auth(move || service.begin_oauth())
        .await
        .unwrap_err();
    assert_eq!(error.code, "auth_logout_pending");
    assert_eq!(error.message, "Finish signing out to continue.");
    assert!(!error.retryable);
}
