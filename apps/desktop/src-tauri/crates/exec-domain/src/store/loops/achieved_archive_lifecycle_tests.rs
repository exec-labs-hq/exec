//! The archive lifecycle must commit cleanup before a restart or restoration.

use super::tests::fixture;
use super::*;
use crate::store::loops::pause_fixtures::NOW;

fn pending() -> Store {
    let store = fixture(&["archive-achieved:true"]);
    let candidate = store
        .achieved_archive_candidates("user-1", NOW, 1)
        .unwrap()
        .remove(0);
    let claimed = store
        .claim_achieved_archive(&candidate, NOW)
        .unwrap()
        .unwrap();
    store
        .record_achieved_archive(&claimed, ArchiveStage::Running, Some("lost-operation"), NOW)
        .unwrap();
    store
}

fn stage(store: &Store) -> String {
    store.lock_connection().unwrap().query_row(
        "SELECT json_extract(text,'$.stage') FROM loop_run_events WHERE run_id='run-1' AND kind='archive' ORDER BY seq DESC LIMIT 1",
        [], |r| r.get(0),
    ).unwrap()
}

fn legacy_complete(store: &Store) {
    // A previous process completed archive removal before recording cleanup.
    store.lock_connection().unwrap().execute_batch(
        "UPDATE threads SET state='archived',archive_commit='snapshot',archived_at=2 WHERE id='thread-1';",
    ).unwrap();
}

#[test]
fn finish_archive_records_cleanup_atomically_before_operation_receipt_loss() {
    let store = pending();
    store.mark_thread_archiving("user-1", "thread-1").unwrap();
    store
        .finish_thread_archive("user-1", "thread-1", "snapshot", 2)
        .unwrap();
    assert_eq!(
        stage(&store),
        "done",
        "archive completion must survive loss of the operation registry before reconciliation"
    );
    let metadata: String = store.lock_connection().unwrap().query_row(
        "SELECT text FROM loop_run_events WHERE run_id='run-1' AND kind='archive' ORDER BY seq DESC LIMIT 1",
        [], |r| r.get(0),
    ).unwrap();
    let ledger: ArchiveLedger = serde_json::from_str(&metadata).unwrap();
    assert_eq!(ledger.attempt, 1);
    assert_eq!(ledger.operation_id.as_deref(), Some("lost-operation"));
}

#[test]
fn crash_then_restore_before_reconciliation_never_rearchives_the_workspace() {
    let store = pending();
    legacy_complete(&store);
    store
        .restore_archived_thread("user-1", "thread-1", "snapshot", "/tmp/exec-1")
        .unwrap();
    assert!(
        store
            .achieved_archive_candidates("user-1", NOW + 20_000, 20)
            .unwrap()
            .is_empty(),
        "restored user work must not become retryable when its previous operation receipt was lost"
    );
    assert_eq!(stage(&store), "done");
    let report: String = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT markdown FROM loop_run_reports WHERE run_id='run-1'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(report, "Saved report");
}

#[test]
fn cleanup_append_failure_rolls_back_both_archive_and_restoration() {
    for restore in [false, true] {
        let store = pending();
        if restore {
            legacy_complete(&store);
        } else {
            store.mark_thread_archiving("user-1", "thread-1").unwrap();
        }
        store.lock_connection().unwrap().execute_batch(
            "CREATE TRIGGER fail_cleanup BEFORE INSERT ON loop_run_events WHEN NEW.code='archive_done' BEGIN SELECT RAISE(ABORT,'fixture failure'); END;",
        ).unwrap();
        let result = if restore {
            store.restore_archived_thread("user-1", "thread-1", "snapshot", "/tmp/exec-1")
        } else {
            store.finish_thread_archive("user-1", "thread-1", "snapshot", 2)
        };
        assert!(
            result.is_err(),
            "lifecycle visibility and cleanup receipt must commit together"
        );
        let state: String = store
            .lock_connection()
            .unwrap()
            .query_row("SELECT state FROM threads WHERE id='thread-1'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(state, if restore { "archived" } else { "archiving" });
        assert_eq!(stage(&store), "running");
    }
}

#[test]
fn lifecycle_receipt_is_owner_scoped_idempotent_bounded_and_fences_old_responses() {
    let store = pending();
    let old = store
        .achieved_archive_candidates("user-1", NOW + 20_000, 1)
        .unwrap()
        .remove(0);
    {
        let mut db = store.lock_connection().unwrap();
        let tx = db.transaction().unwrap();
        complete_workspace_archive(&tx, "other", "thread-1", NOW).unwrap();
        for _ in 0..super::super::events::MAX_RUN_EVENTS - 2 {
            super::super::events::append_event(&tx, "run-1", "notice", None, "Saved.", NOW)
                .unwrap();
        }
        tx.commit().unwrap();
    }
    assert_eq!(stage(&store), "running");
    store.mark_thread_archiving("user-1", "thread-1").unwrap();
    store
        .finish_thread_archive("user-1", "thread-1", "snapshot", 2)
        .unwrap();
    assert!(!store
        .record_achieved_archive(&old, ArchiveStage::Failed, None, NOW + 30_000)
        .unwrap());
    let db = store.lock_connection().unwrap();
    let before: (i64, i64) = db
        .query_row(
            "SELECT COUNT(*),MAX(seq) FROM loop_run_events WHERE run_id='run-1'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    complete_workspace_archive(&db, "user-1", "thread-1", NOW + 40_000).unwrap();
    let after: (i64, i64) = db
        .query_row(
            "SELECT COUNT(*),MAX(seq) FROM loop_run_events WHERE run_id='run-1'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(after, before);
    assert_eq!(after.0, super::super::events::MAX_RUN_EVENTS);
}
