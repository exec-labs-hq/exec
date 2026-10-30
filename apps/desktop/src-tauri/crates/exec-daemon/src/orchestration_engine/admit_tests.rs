//! Queued dependencies must remain discoverable after their predecessors fail.

use exec_domain::orchestration::service::{DelegateRequest, Ending};

use crate::orchestration_engine::tests::{item, setup, NOW};

#[test]
fn a_tick_propagates_failure_through_a_queued_dependency_chain() {
    let h = setup();
    let mut b = item("b", "Review A");
    b.depends_on = vec!["a".into()];
    let mut c = item("c", "Review B");
    c.depends_on = vec!["b".into()];
    let delegated = h
        .service
        .delegate(
            &h.root_conv,
            &DelegateRequest {
                items: vec![item("a", "Research"), b, c],
                window: Some(3),
            },
            NOW,
        )
        .unwrap();
    h.engine.tick(NOW + 1).unwrap();
    assert_eq!(h.managed.created.lock().unwrap().len(), 1);
    h.service
        .finalize(
            &delegated.receipts[0].worker_id,
            1,
            Ending::Failed("spawn_failed"),
            NOW + 2,
        )
        .unwrap();

    // Finalization settles B in its immediate dispatch pass. C was not in that
    // snapshot, so the engine must discover its remaining durable queue row.
    let queued_before: i64 = h
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM orchestration_queued_requests WHERE parent_run_id = ?1",
            [&h.run_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(queued_before, 1);
    let summary = h.engine.tick(NOW + 3).unwrap();
    let connection = h.store.lock_connection().unwrap();
    let queued_after: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM orchestration_queued_requests WHERE parent_run_id = ?1",
            [&h.run_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        queued_after, 0,
        "a queued descendant must not remain stranded"
    );
    assert_eq!(summary.admitted_runs, 1);
    let failed: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM orchestration_workers
             WHERE run_id = ?1 AND name IN ('b', 'c') AND state = 'failed'",
            [&h.run_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(failed, 2);
    assert_eq!(h.managed.created.lock().unwrap().len(), 1);
}
