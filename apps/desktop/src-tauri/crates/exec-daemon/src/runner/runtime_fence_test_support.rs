//! Child-process fixtures for runner authority loss.

use std::sync::Arc;

pub(super) struct OwnedPtyCleanup(pub(super) Arc<exec_domain::pty::PtyManager>);

impl Drop for OwnedPtyCleanup {
    fn drop(&mut self) {
        self.0.close_all();
    }
}

struct NoPrincipal;

impl exec_domain::execution_context::PrincipalProvider for NoPrincipal {
    fn current_principal(&self) -> Option<exec_domain::VerifiedPrincipal> {
        None
    }
}

pub(super) fn spawn_fixture_terminal(
    ptys: &Arc<exec_domain::pty::PtyManager>,
    root: &std::path::Path,
    id: &str,
    user: &str,
) {
    try_spawn_fixture_terminal(ptys, root, id, user).unwrap();
}

fn try_spawn_fixture_terminal(
    ptys: &Arc<exec_domain::pty::PtyManager>,
    root: &std::path::Path,
    id: &str,
    user: &str,
) -> Result<(), exec_domain::reliability::ServiceError> {
    let context = exec_domain::AppContext::new(
        Arc::new(NoPrincipal),
        Arc::new(exec_domain::event_sink::NullEventSink),
        Arc::new(exec_domain::SystemClock),
    );
    exec_domain::pty::spawn_pty(
        &context,
        exec_domain::SubscriberId::from_authorized_host_id("fixture".into()),
        id.into(),
        "thread".into(),
        user.into(),
        root.into(),
        80,
        24,
        exec_domain::pty::PtyLaunch::agent("/bin/sleep".into(), vec!["30".into()]),
        ptys,
        None,
    )
}

#[test]
fn superseded_runner_generation_cannot_overwrite_a_newer_claim() {
    use super::PersistedEnrollment;

    let root = tempfile::tempdir().unwrap();
    let original = PersistedEnrollment {
        enrollment_id: "enrollment-fixture".into(),
        host_id: Some("host-fixture".into()),
        user_id: "owner".into(),
        organization_id: None,
        identity_generation: 1,
        enrollment_generation: 0,
        api_base_url: "http://127.0.0.1:12345".into(),
        lease_token: "synthetic-lease".into(),
        lease_expires_at_ms: 100,
        revoked: false,
    }
    .commit_claim(root.path())
    .unwrap();

    let mut different_owner = original.clone();
    different_owner.user_id = "unrelated-owner".into();
    assert!(
        matches!(different_owner.commit_claim(root.path()), Err(code) if code == "enrollment_owner_conflict")
    );
    let mut replacement = original.clone();
    replacement.lease_expires_at_ms = 200;
    let replacement = replacement.commit_claim(root.path()).unwrap();
    assert!(replacement.enrollment_generation > original.enrollment_generation);
    assert_eq!(replacement.lease_token, original.lease_token);

    let mut late_renewal = original.clone();
    late_renewal.lease_expires_at_ms = 300;
    assert!(!late_renewal
        .replace_if_current(root.path(), &original)
        .unwrap());
    let current = PersistedEnrollment::load(root.path()).unwrap().unwrap();
    assert_eq!(
        current.enrollment_generation,
        replacement.enrollment_generation
    );
    assert_eq!(current.lease_expires_at_ms, 200);
}

#[test]
fn registered_pty_is_reaped_if_the_same_account_changes_epoch_during_spawn() {
    use exec_domain::auth_session::{AccountError, AccountLease, AuthSessionPort};
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct ScopeChangesAtRegistration(AtomicUsize);
    impl AuthSessionPort for ScopeChangesAtRegistration {
        fn current_account(&self) -> Result<Option<AccountLease>, AccountError> {
            // Capture and pre-spawn checks authorize epoch 1. Scope changes
            // only after the process has been created and registered.
            let read = self.0.fetch_add(1, Ordering::SeqCst);
            Ok(Some(AccountLease {
                user_id: "fixture-owner".into(),
                epoch: if read < 2 { 1 } else { 2 },
            }))
        }
    }

    let fixture = tempfile::tempdir().unwrap();
    let ptys = exec_domain::pty::PtyManager::new();
    let _cleanup = OwnedPtyCleanup(ptys.clone());
    let authority = Arc::new(ScopeChangesAtRegistration(AtomicUsize::new(0)));
    ptys.bind_runner_accounts(authority.clone());
    let result = try_spawn_fixture_terminal(&ptys, fixture.path(), "stale-pty", "fixture-owner");
    assert_eq!(result.unwrap_err().code, "authentication_required");
    assert_eq!(authority.0.load(Ordering::SeqCst), 3);
    assert!(!ptys.is_live("stale-pty"));
}
