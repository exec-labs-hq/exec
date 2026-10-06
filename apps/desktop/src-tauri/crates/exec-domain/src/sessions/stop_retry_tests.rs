//! An expired DB lease is not proof that the in-process starter has exited.
use super::fake_effects::FakeEffects;
use super::service::SessionService;
use super::worker_fixtures::{new_workspace, spec, store};
use crate::store::sessions::{StartState, StopTarget, START_LEASE_MS};
use std::sync::{atomic::Ordering, Arc};
use std::time::Duration;
#[test]
fn an_expired_starter_still_cannot_escape_a_completed_stop() {
    let store = store();
    let effects = Arc::new(FakeEffects::new(store.clone(), 1000));
    let service =
        SessionService::new(store, effects.clone()).with_stop_wait(Duration::from_millis(1));
    service
        .agent_start("user-1", "key", &spec(new_workspace(), false), 1_000_000)
        .unwrap();
    let (_, epoch) = service.store.claim_next_start(1000).unwrap().unwrap();
    assert!(service
        .store
        .advance_start(
            "key",
            epoch,
            StartState::WorkspaceReady,
            &Default::default(),
            1000
        )
        .unwrap());
    let (guard, token) = service.registry.begin("key").unwrap();
    service
        .store
        .request_stop("user-1", StopTarget::Request("key"), 1001)
        .unwrap();
    effects
        .clock
        .store(1000 + START_LEASE_MS + 1, Ordering::SeqCst);
    assert!(!service.run_stops_checked().unwrap());
    assert!(
        token.is_cancelled(),
        "transactional stops must signal active starters"
    );
    assert_eq!(effects.count("close_conversation"), 0);
    assert!(service
        .store
        .start_request("key")
        .unwrap()
        .unwrap()
        .closed_at_ms
        .is_none());
    drop(guard);
    assert!(service.run_stops_checked().unwrap());
}
