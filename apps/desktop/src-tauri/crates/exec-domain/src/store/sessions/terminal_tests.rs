use super::tests::{accept, store};
use super::*;

const NOW: i64 = 1_700_000_000_000;

#[test]
fn a_terminal_start_never_moves_again() {
    let store = store();
    accept(&store, "k", "go");
    let (_, epoch) = store.claim_next_start(NOW).unwrap().unwrap();
    assert!(store
        .advance_start(
            "k",
            epoch,
            StartState::Prompted,
            &StartPatch::default(),
            NOW + 1
        )
        .unwrap());
    assert!(!store
        .advance_start(
            "k",
            epoch,
            StartState::PromptSending,
            &StartPatch::default(),
            NOW + 2
        )
        .unwrap());
    assert!(!store.fail_start("k", epoch, "late", None, NOW + 3).unwrap());
    assert!(!store.renew_start_lease("k", epoch, NOW + 3).unwrap());
    assert!(store
        .claim_next_start(NOW + START_LEASE_MS * 10)
        .unwrap()
        .is_none());
}

#[test]
fn a_failure_records_its_reason_and_frees_the_lease() {
    let store = store();
    accept(&store, "k", "go");
    let (_, epoch) = store.claim_next_start(NOW).unwrap().unwrap();
    assert!(store
        .fail_start(
            "k",
            epoch,
            "network_unavailable",
            Some("dns failed"),
            NOW + 1
        )
        .unwrap());
    let failed = store.start_request("k").unwrap().unwrap();
    assert_eq!(
        (
            failed.state,
            failed.reason_code.as_deref(),
            failed.lease_expires_at_ms
        ),
        (StartState::Failed, Some("network_unavailable"), None)
    );
}

#[test]
fn an_overdue_open_start_is_listed_and_a_finished_one_is_not() {
    let store = store();
    accept(&store, "b-open", "go");
    accept(&store, "a-done", "again");
    let (claimed, epoch) = store.claim_next_start(NOW).unwrap().unwrap();
    assert_eq!(claimed.idempotency_key, "a-done");
    store
        .advance_start(
            "a-done",
            epoch,
            StartState::Prompted,
            &StartPatch::default(),
            NOW,
        )
        .unwrap();
    let overdue = store.overdue_starts(NOW + 3_600_001, 10).unwrap();
    assert_eq!(overdue, vec!["b-open".to_string()]);
    assert!(store.overdue_starts(NOW, 10).unwrap().is_empty());
}
