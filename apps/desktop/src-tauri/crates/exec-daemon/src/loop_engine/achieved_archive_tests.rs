//! Drive cleanup after the real report and SessionService close paths.

use super::*;
use crate::loop_engine::test_support::{add_queued_run, world, World, NOW};
use exec_domain::loops::verdict::Verdict;
use exec_domain::store::loops::ReportRequest;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

pub(super) fn achieved_world(close: bool) -> World {
    let world = world();
    let (_, run) = add_queued_run(&world.store, 1);
    world.engine.pass();
    world.sessions.run_one_start();
    world.engine.pass();
    world
        .store
        .report_loop_run(&ReportRequest {
            user_id: "user-1",
            run_id: &run,
            status: Verdict::Achieved,
            summary: "Done.",
            report: Some("# Saved result"),
            now_ms: NOW,
            home: None,
        })
        .unwrap();
    world.engine.pass();
    if close {
        assert!(world.sessions.run_stops());
    }
    world
}

pub(super) struct FakeArchive {
    pub calls: Mutex<Vec<&'static str>>,
    pub state: Mutex<ArchiveOperation>,
    pub fail_start: bool,
    pub account_reads: AtomicU64,
    pub change_epoch: bool,
}

impl FakeArchive {
    fn new() -> Self {
        Self {
            calls: Mutex::new(Vec::new()),
            state: Mutex::new(ArchiveOperation::Pending),
            fail_start: false,
            account_reads: AtomicU64::new(0),
            change_epoch: false,
        }
    }
    fn starts(&self) -> usize {
        self.calls
            .lock()
            .unwrap()
            .iter()
            .filter(|s| **s == "start")
            .count()
    }
}

impl ArchiveEffects for FakeArchive {
    fn start(&self, _: &AchievedArchive, _: &AccountLease) -> Result<String, ArchiveStartError> {
        self.calls.lock().unwrap().push("start");
        if self.fail_start {
            Err(ArchiveStartError::Failed)
        } else {
            Ok("operation-1".into())
        }
    }
    fn status(&self, _: &str, _: &str) -> Result<ArchiveOperation, &'static str> {
        Ok(*self.state.lock().unwrap())
    }
    fn cancel(&self, _: &str, _: &str, _: &AccountLease) {
        self.calls.lock().unwrap().push("cancel");
    }
}
impl AuthSessionPort for FakeArchive {
    fn current_account(
        &self,
    ) -> Result<Option<AccountLease>, exec_domain::auth_session::AccountError> {
        let read = self.account_reads.fetch_add(1, Ordering::SeqCst);
        Ok(Some(AccountLease {
            user_id: "user-1".into(),
            epoch: if self.change_epoch && read > 0 { 2 } else { 1 },
        }))
    }
}

#[test]
fn same_user_epoch_change_fences_start() {
    let world = achieved_world(true);
    let effects = FakeArchive {
        change_epoch: true,
        ..FakeArchive::new()
    };
    assert!(reconcile_achieved_archives(&world.store, &effects, NOW + 1).is_err());
    assert_eq!(
        effects.starts(),
        0,
        "a user id match never substitutes for the captured epoch"
    );
}

#[test]
fn same_user_epoch_change_fences_cancel() {
    let world = achieved_world(true);
    let mut effects = FakeArchive::new();
    reconcile_achieved_archives(&world.store, &effects, NOW + 1).unwrap();
    effects.change_epoch = true;
    effects.account_reads.store(0, Ordering::SeqCst);
    assert!(reconcile_achieved_archives(&world.store, &effects, NOW + 600_001).is_err());
    assert!(!effects.calls.lock().unwrap().contains(&"cancel"));
}

#[test]
fn achievement_waits_for_parent_close_and_never_overlaps_pending_operation() {
    let world = achieved_world(false);
    let effects = FakeArchive::new();
    reconcile_achieved_archives(&world.store, &effects, NOW + 1).unwrap();
    assert_eq!(effects.starts(), 0);
    world.sessions.run_stops();
    reconcile_achieved_archives(&world.store, &effects, NOW + 2).unwrap();
    reconcile_achieved_archives(&world.store, &effects, NOW + 20_000).unwrap();
    assert_eq!(effects.starts(), 1);
    assert_eq!(
        world
            .store
            .achieved_archive_candidates("user-1", NOW + 40_000, 20)
            .unwrap()[0]
            .ledger
            .operation_id
            .as_deref(),
        Some("operation-1")
    );
}

#[test]
fn three_failures_preserve_workspace_and_stop_retrying() {
    let world = achieved_world(true);
    let effects = FakeArchive {
        fail_start: true,
        ..FakeArchive::new()
    };
    for now in [NOW + 1, NOW + 5_001, NOW + 15_001, NOW + 1_000_000] {
        reconcile_achieved_archives(&world.store, &effects, now).unwrap();
    }
    assert_eq!(effects.starts(), 3);
    let thread = world.run_text("run-1", "thread_id");
    assert_eq!(
        world
            .store
            .thread("user-1", &thread)
            .unwrap()
            .unwrap()
            .state,
        "active"
    );
}

#[test]
fn uncertain_long_operation_is_cancelled_and_never_restarted() {
    let world = achieved_world(true);
    let effects = FakeArchive::new();
    reconcile_achieved_archives(&world.store, &effects, NOW + 1).unwrap();
    reconcile_achieved_archives(&world.store, &effects, NOW + 600_001).unwrap();
    reconcile_achieved_archives(&world.store, &effects, NOW + 630_001).unwrap();
    reconcile_achieved_archives(&world.store, &effects, NOW + 1_000_000).unwrap();
    assert_eq!(effects.starts(), 1);
    assert!(effects.calls.lock().unwrap().contains(&"cancel"));
}

#[test]
fn completed_archive_after_crash_records_receipt_without_another_start() {
    let world = achieved_world(true);
    let effects = FakeArchive::new();
    reconcile_achieved_archives(&world.store, &effects, NOW + 1).unwrap();
    let thread = world.run_text("run-1", "thread_id");
    // Model a legacy daemon finishing archive before the atomic receipt hook.
    world
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE threads SET state='archived',archive_commit=?1,archived_at=2 WHERE id=?2",
            ("a".repeat(40), &thread),
        )
        .unwrap();
    *effects.state.lock().unwrap() = ArchiveOperation::Missing;
    reconcile_achieved_archives(&world.store, &effects, NOW + 20_000).unwrap();
    assert_eq!(effects.starts(), 1);
    assert!(world
        .store
        .achieved_archive_candidates("user-1", NOW + 1_000_000, 20)
        .unwrap()
        .is_empty());
    let text: String = world
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT markdown FROM loop_run_reports WHERE run_id='run-1'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(text, "# Saved result");
}

#[test]
fn live_work_admitted_between_query_and_claim_preserves_workspace() {
    let world = achieved_world(true);
    let row = world
        .store
        .achieved_archive_candidates("user-1", NOW + 1, 20)
        .unwrap()
        .remove(0);
    world
        .store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "UPDATE runs SET phase='running',outcome=NULL,ended_at_ms=NULL WHERE id='run-1';",
        )
        .unwrap();
    assert!(world
        .store
        .claim_achieved_archive(&row, NOW + 1)
        .unwrap()
        .is_none());
}
