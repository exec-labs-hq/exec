use super::tests::{accept, store};
use super::*;

const NOW: i64 = 1_700_000_000_000;

#[test]
fn stopping_a_start_that_created_nothing_closes_it_at_once() {
    let store = store();
    accept(&store, "k", "go");
    let outcome = store
        .request_stop("user-1", StopTarget::Request("k"), NOW)
        .unwrap()
        .unwrap();
    assert!(outcome.closed);
    assert_eq!(outcome.request_state, StartState::Failed);
    let row = store.start_request("k").unwrap().unwrap();
    assert_eq!(
        (row.reason_code.as_deref(), row.closed_at_ms),
        (Some("cancelled"), Some(NOW))
    );
    assert!(store.starts_needing_close(10).unwrap().is_empty());
}

#[test]
fn a_stop_fences_an_in_flight_starter_so_no_spawn_or_prompt_begins() {
    let store = store();
    accept(&store, "k", "go");
    let (_, epoch) = store.claim_next_start(NOW).unwrap().unwrap();
    assert!(store
        .advance_start(
            "k",
            epoch,
            StartState::WorkspaceReady,
            &StartPatch::default(),
            NOW + 1
        )
        .unwrap());
    let outcome = store
        .request_stop("user-1", StopTarget::Request("k"), NOW + 2)
        .unwrap()
        .unwrap();
    assert!(!outcome.closed, "a stop worker must close what may exist");
    assert!(!store
        .advance_start(
            "k",
            epoch,
            StartState::SessionSpawning,
            &StartPatch::default(),
            NOW + 3
        )
        .unwrap());
    assert!(!store
        .advance_start(
            "k",
            epoch,
            StartState::PromptSending,
            &StartPatch::default(),
            NOW + 3
        )
        .unwrap());
    let row = store.start_request("k").unwrap().unwrap();
    assert_eq!(
        (row.state, row.reason_code.as_deref()),
        (StartState::Failed, Some("cancelled"))
    );
    assert_eq!(row.lease_epoch, epoch + 1);
    assert_eq!(store.starts_needing_close(10).unwrap().len(), 1);
}

#[test]
fn a_stopped_start_is_never_claimed_again() {
    let store = store();
    accept(&store, "k", "go");
    let (_, _) = store.claim_next_start(NOW).unwrap().unwrap();
    store
        .request_stop("user-1", StopTarget::Request("k"), NOW + 1)
        .unwrap();
    assert!(store
        .claim_next_start(NOW + super::START_LEASE_MS * 5)
        .unwrap()
        .is_none());
}

#[test]
fn stopping_twice_is_stopping_once() {
    let store = store();
    accept(&store, "k", "go");
    let (_, epoch) = store.claim_next_start(NOW).unwrap().unwrap();
    store
        .advance_start(
            "k",
            epoch,
            StartState::SessionCreated,
            &StartPatch::default(),
            NOW + 1,
        )
        .unwrap();
    let first = store
        .request_stop("user-1", StopTarget::Request("k"), NOW + 2)
        .unwrap()
        .unwrap();
    let second = store
        .request_stop("user-1", StopTarget::Request("k"), NOW + 9)
        .unwrap()
        .unwrap();
    assert_eq!(first, second);
    let row = store.start_request("k").unwrap().unwrap();
    assert_eq!(row.stop_requested_at_ms, Some(NOW + 2));
    assert_eq!(row.lease_epoch, epoch + 1, "the epoch moved once");
}

#[test]
fn a_session_is_found_by_its_conversation_and_only_by_its_owner() {
    let store = store();
    let AcceptOutcome::Created(request) = accept(&store, "k", "go") else {
        panic!()
    };
    assert!(store
        .request_stop(
            "user-2",
            StopTarget::Conversation(&request.conversation_id),
            NOW
        )
        .unwrap()
        .is_none());
    assert!(store
        .request_stop("user-1", StopTarget::Conversation("nope"), NOW)
        .unwrap()
        .is_none());
    assert!(store
        .request_stop(
            "user-1",
            StopTarget::Conversation(&request.conversation_id),
            NOW
        )
        .unwrap()
        .is_some());
}

#[test]
fn a_prompted_session_stays_prompted_until_the_stop_worker_closes_it() {
    let store = store();
    accept(&store, "k", "go");
    let (_, epoch) = store.claim_next_start(NOW).unwrap().unwrap();
    store
        .advance_start(
            "k",
            epoch,
            StartState::Prompted,
            &StartPatch::default(),
            NOW + 1,
        )
        .unwrap();
    let outcome = store
        .request_stop("user-1", StopTarget::Request("k"), NOW + 2)
        .unwrap()
        .unwrap();
    assert!(!outcome.closed);
    assert_eq!(outcome.request_state, StartState::Prompted);
    store.mark_start_closed("k", NOW + 3).unwrap();
    assert!(store.starts_needing_close(10).unwrap().is_empty());
    assert_eq!(
        store.start_request("k").unwrap().unwrap().closed_at_ms,
        Some(NOW + 3)
    );
}
