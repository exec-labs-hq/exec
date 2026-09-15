use std::time::Duration;

use super::*;

fn manager() -> OperationManager {
    OperationManager::with_limits(Duration::from_secs(300), 2, 10)
}

#[test]
fn target_is_exclusive_until_terminal_state() {
    let manager = manager();
    let first = manager
        .start(
            OperationKind::CloneRepository,
            Some("/repository".into()),
            "starting",
            "Starting clone…",
        )
        .unwrap();
    let conflict = manager.start(
        OperationKind::RegisterRepository,
        Some("/repository".into()),
        "starting",
        "Starting registration…",
    );
    assert_eq!(conflict.unwrap_err().code, "conflict");

    manager
        .finish(
            &first.snapshot.id,
            OperationState::Succeeded,
            "complete",
            "Clone complete.",
            None,
            None,
        )
        .unwrap();
    assert!(manager
        .start(
            OperationKind::RegisterRepository,
            Some("/repository".into()),
            "starting",
            "Starting registration…",
        )
        .is_ok());
}

#[test]
fn terminal_transition_commits_exactly_once() {
    let manager = manager();
    let started = manager
        .start(
            OperationKind::ScaffoldRepository,
            None,
            "starting",
            "Starting…",
        )
        .unwrap();
    let first = manager
        .finish(
            &started.snapshot.id,
            OperationState::Succeeded,
            "complete",
            "Complete.",
            None,
            None,
        )
        .unwrap();
    let late_cancel = manager
        .finish(
            &started.snapshot.id,
            OperationState::Cancelled,
            "cancelled",
            "Cancelled.",
            None,
            None,
        )
        .unwrap();
    assert!(first.committed);
    assert!(!late_cancel.committed);
    assert_eq!(late_cancel.snapshot.state, OperationState::Succeeded);
}

#[test]
fn concurrent_terminal_race_has_one_winner() {
    use std::sync::{Arc, Barrier};
    use std::thread;

    let manager = Arc::new(manager());
    let started = manager
        .start(
            OperationKind::CloneRepository,
            None,
            "starting",
            "Starting…",
        )
        .unwrap();
    let barrier = Arc::new(Barrier::new(3));
    let mut joins = Vec::new();
    for state in [OperationState::Succeeded, OperationState::TimedOut] {
        let manager = manager.clone();
        let barrier = barrier.clone();
        let id = started.snapshot.id.clone();
        joins.push(thread::spawn(move || {
            barrier.wait();
            manager
                .finish(&id, state, "terminal", "Terminal.", None, None)
                .unwrap()
        }));
    }
    barrier.wait();
    let results = joins
        .into_iter()
        .map(|join| join.join().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(results.iter().filter(|result| result.committed).count(), 1);
    assert_eq!(results[0].snapshot.state, results[1].snapshot.state);
}

#[tokio::test]
async fn cancellation_wakes_waiters_and_is_idempotent() {
    let manager = manager();
    let mut started = manager
        .start(OperationKind::CreateWorktree, None, "starting", "Starting…")
        .unwrap();
    assert!(!started.cancellation.is_cancelled());
    manager.request_cancel(&started.snapshot.id).unwrap();
    started.cancellation.cancelled().await;
    assert!(started.cancellation.is_cancelled());
    assert_eq!(
        manager.request_cancel(&started.snapshot.id).unwrap().state,
        OperationState::Cancelling
    );
}

#[test]
fn progress_is_clamped_and_ignored_after_cancelling() {
    let manager = manager();
    let started = manager
        .start(OperationKind::RemoveWorktree, None, "starting", "Starting…")
        .unwrap();
    let progress = manager
        .progress(&started.snapshot.id, "git", "Removing…", Some(120.0))
        .unwrap();
    assert_eq!(progress.percent, Some(100.0));
    manager.request_cancel(&started.snapshot.id).unwrap();
    let stale = manager
        .progress(&started.snapshot.id, "git", "Late output", Some(50.0))
        .unwrap();
    assert_eq!(stale.state, OperationState::Cancelling);
    assert_eq!(stale.phase, "cancelling");
}

#[test]
fn active_operation_limit_is_enforced() {
    let manager = manager();
    manager
        .start(OperationKind::CloneRepository, None, "starting", "One")
        .unwrap();
    manager
        .start(OperationKind::ScaffoldRepository, None, "starting", "Two")
        .unwrap();
    let error = manager
        .start(OperationKind::RegisterRepository, None, "starting", "Three")
        .unwrap_err();
    assert_eq!(error.code, "resource_busy");
}
