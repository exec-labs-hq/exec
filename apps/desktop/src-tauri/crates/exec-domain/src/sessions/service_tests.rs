//! `agent_start` and `agent_stop` as services: receipts, replays, conflicts,
//! the bound, and the stop lane.

use std::sync::Arc;
use std::time::Duration;

use super::fake_effects::FakeEffects;
use super::service::{SessionService, StartError, StarterRegistry};
use super::spec::Workspace;
use super::worker_fixtures::{new_workspace, spec, store};
use crate::store::sessions::{StartState, StopTarget};

const NOW: i64 = 1_700_000_000_000;

fn service() -> (SessionService, Arc<FakeEffects>) {
    let store = store();
    let effects = Arc::new(FakeEffects::new(store.clone(), NOW));
    let service =
        SessionService::new(store, effects.clone()).with_stop_wait(Duration::from_millis(60));
    (service, effects)
}

#[test]
fn a_start_returns_a_receipt_before_any_effect_runs() {
    let (service, effects) = service();
    let receipt = service
        .agent_start(
            "user-1",
            "k",
            &spec(new_workspace(), false),
            NOW + 1_000_000,
        )
        .unwrap();
    assert!(receipt.created);
    assert_eq!(receipt.request.state, StartState::Accepted);
    assert!(
        effects.calls().is_empty(),
        "the slow work belongs to the worker"
    );
}

#[test]
fn a_replay_returns_the_current_row_and_a_different_spec_is_a_conflict() {
    let (service, _) = service();
    let first = service
        .agent_start(
            "user-1",
            "k",
            &spec(new_workspace(), false),
            NOW + 1_000_000,
        )
        .unwrap();
    let again = service
        .agent_start(
            "user-1",
            "k",
            &spec(new_workspace(), false),
            NOW + 1_000_000,
        )
        .unwrap();
    assert!(!again.created);
    assert_eq!(again.request.conversation_id, first.request.conversation_id);
    let mut other = spec(new_workspace(), false);
    other.prompt = "Something else.".into();
    assert_eq!(
        service.agent_start("user-1", "k", &other, NOW + 1_000_000),
        Err(StartError::IdempotencyConflict)
    );
}

#[test]
fn an_invalid_spec_a_bad_key_and_a_missing_repository_are_refused_without_a_row() {
    let (service, _) = service();
    let mut bad = spec(new_workspace(), false);
    bad.prompt = " ".into();
    assert_eq!(
        service.agent_start("user-1", "k", &bad, NOW + 10),
        Err(StartError::Invalid)
    );
    assert_eq!(
        service.agent_start("user-1", "", &spec(new_workspace(), false), NOW + 10),
        Err(StartError::Invalid)
    );
    let mut unknown = spec(new_workspace(), false);
    unknown.repository_id = "nope".into();
    assert_eq!(
        service.agent_start("user-1", "k", &unknown, NOW + 10),
        Err(StartError::RepositoryUnavailable)
    );
    assert!(service.store.start_request("k").unwrap().is_none());
}

#[test]
fn the_fourth_open_start_is_busy() {
    let (service, _) = service();
    for key in ["a", "b", "c"] {
        service
            .agent_start("user-1", key, &spec(new_workspace(), false), NOW + 10)
            .unwrap();
    }
    assert_eq!(
        service.agent_start("user-1", "d", &spec(new_workspace(), false), NOW + 10),
        Err(StartError::Busy)
    );
}

#[test]
fn the_start_lane_runs_one_request_and_reports_when_there_is_none() {
    let (service, effects) = service();
    assert!(!service.run_one_start());
    service
        .agent_start(
            "user-1",
            "k",
            &spec(new_workspace(), false),
            NOW + 1_000_000,
        )
        .unwrap();
    assert!(service.run_one_start());
    assert_eq!(
        service.store.start_request("k").unwrap().unwrap().state,
        StartState::Prompted
    );
    assert_eq!(effects.count("spawn_session"), 1);
    assert!(!service.run_one_start());
}

#[test]
fn a_stop_by_request_key_works_before_any_session_exists() {
    let (service, effects) = service();
    service
        .agent_start(
            "user-1",
            "k",
            &spec(new_workspace(), false),
            NOW + 1_000_000,
        )
        .unwrap();
    let receipt = service
        .agent_stop("user-1", StopTarget::Request("k"))
        .unwrap()
        .unwrap();
    assert!(
        receipt.closed,
        "nothing was created, so it is closed at once"
    );
    assert!(!service.run_one_start(), "a stopped start is never claimed");
    assert!(effects.calls().is_empty());
}

#[test]
fn agent_stop_is_idempotent_and_unknown_targets_are_nothing() {
    let (service, _) = service();
    service
        .agent_start(
            "user-1",
            "k",
            &spec(new_workspace(), false),
            NOW + 1_000_000,
        )
        .unwrap();
    let first = service
        .agent_stop("user-1", StopTarget::Request("k"))
        .unwrap();
    let second = service
        .agent_stop("user-1", StopTarget::Request("k"))
        .unwrap();
    assert_eq!(first, second);
    assert_eq!(
        service
            .agent_stop("user-1", StopTarget::Request("nope"))
            .unwrap(),
        None
    );
    assert_eq!(
        service
            .agent_stop("user-2", StopTarget::Request("k"))
            .unwrap(),
        None,
        "another person's request is not found"
    );
}

#[test]
fn the_stop_lane_closes_a_prompted_session_revokes_its_capability_and_marks_it_closed() {
    let (service, effects) = service();
    service
        .agent_start(
            "user-1",
            "k",
            &spec(
                Workspace::Existing {
                    thread_id: "l0123456789a".into(),
                },
                false,
            ),
            NOW + 1_000_000,
        )
        .unwrap();
    assert!(service.run_one_start());
    let spawn = effects.spawned_with.lock().unwrap()[0].clone();
    let receipt = service
        .agent_stop("user-1", StopTarget::Conversation(&spawn.conversation_id))
        .unwrap()
        .unwrap();
    assert!(!receipt.closed, "a worker must close what exists");
    assert!(service.run_stops());
    assert_eq!(effects.count("close_conversation"), 1);
    let token = effects.token_for(&spawn.conversation_id);
    assert!(service
        .store
        .verify_conversation_capability(&token, NOW)
        .unwrap()
        .is_none());
    assert!(service
        .store
        .start_request("k")
        .unwrap()
        .unwrap()
        .closed_at_ms
        .is_some());
    assert!(!service.run_stops(), "nothing is left to close");
}

#[test]
fn a_close_waits_for_the_starter_so_a_late_spawn_cannot_escape() {
    let (service, effects) = service();
    service
        .agent_start(
            "user-1",
            "k",
            &spec(new_workspace(), false),
            NOW + 1_000_000,
        )
        .unwrap();
    let (_, epoch) = service.store.claim_next_start(NOW).unwrap().unwrap();
    service
        .store
        .advance_start(
            "k",
            epoch,
            StartState::WorkspaceReady,
            &Default::default(),
            NOW,
        )
        .unwrap();
    let (guard, _token) = service.registry.begin("k").unwrap();
    let receipt = service
        .agent_stop("user-1", StopTarget::Request("k"))
        .unwrap()
        .unwrap();
    assert!(
        !receipt.closed,
        "a session may exist, so a worker must close it"
    );
    assert!(
        !service.run_stops(),
        "the close waits while the starter is still active"
    );
    assert_eq!(effects.count("close_conversation"), 0);
    drop(guard);
    assert!(service.run_stops());
    assert_eq!(effects.count("close_conversation"), 1);
}

#[test]
fn the_registry_runs_one_starter_per_key_and_signals_it() {
    let registry = StarterRegistry::default();
    let (guard, token) = registry.begin("k").unwrap();
    assert!(registry.begin("k").is_none());
    assert!(registry.is_active("k") && !token.is_cancelled());
    registry.cancel("k");
    assert!(token.is_cancelled());
    assert!(!registry.wait_until_gone("k", Duration::from_millis(30)));
    drop(guard);
    assert!(registry.wait_until_gone("k", Duration::from_millis(30)));
    assert!(registry.begin("k").is_some());
}
