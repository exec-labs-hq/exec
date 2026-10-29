use super::tests::{fixture, open, registration};
use crate::store::orchestration::LeaseAction;

#[test]
fn external_root_retirement_releases_its_own_cooperative_write_lease() {
    let (store, _dir, path) = fixture();
    let mut registration = registration(&path);
    registration.policy.allow_write = true;
    store.mcp_client_create(registration).unwrap();
    let mut request = open(&path);
    request.requested_policy.allow_write = true;
    let first = store.open_external_session(request).unwrap();
    let second = store.open_external_session(open(&path)).unwrap();
    let now = chrono::Utc::now().timestamp_millis();
    store
        .orchestration_lease(&first.actor_id, LeaseAction::Acquire, now)
        .unwrap();
    store
        .close_external_session(&first.session_id, now + 1)
        .unwrap();
    let acquired = store.orchestration_lease(&second.actor_id, LeaseAction::Acquire, now + 2);
    assert!(
        acquired.is_ok(),
        "retired external root must release only its own lease: {acquired:?}"
    );
}
