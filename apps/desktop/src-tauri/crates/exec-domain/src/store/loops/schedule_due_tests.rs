//! Damaged schedule rows are bounded, reported, and set aside without being rewritten.
use rusqlite::params;

use super::schedule_tests::{create_unscheduled_loop, fixture, schedule};
use super::*;
use crate::loops::schedule::ScheduleState;
use crate::store::Store;

const CORRUPT: usize = 70;

/// More damaged rows than one scan may read (`max(4 * limit, 64)`), all due before the healthy Loop.
fn store_with_corrupt_rows_ahead_of_a_healthy_loop() -> (Store, String) {
    let store = fixture();
    {
        let db = store.lock_connection().unwrap();
        for index in 0..CORRUPT {
            let id = format!("corrupt-{index:02}");
            db.execute(
                "INSERT INTO loops(
                   id,user_id,organization_id,repository_id,slug,name,goal,
                   schedule_json,schedule_state,time_limit_seconds,next_due_at_ms,
                   created_at_ms,updated_at_ms
                 ) VALUES(?1,'user-1','','repository-1',?1,'Broken','Broken','{\"times\":[]}','enabled',3600,1,1,1)",
                params![id],
            )
            .unwrap();
        }
    }
    let healthy = create_unscheduled_loop(&store, "healthy", 1_700_000_000_000);
    store
        .set_loop_schedule(
            "user-1",
            &healthy.id,
            LoopScheduleUpdate {
                settings: Default::default(),
                expected_version: healthy.version,
                schedule: &schedule(),
                state: ScheduleState::Enabled,
                time_limit_seconds: 3_600,
                now_ms: 1_700_000_000_000,
            },
        )
        .unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE loops SET next_due_at_ms=20 WHERE id=?1",
            params![&healthy.id],
        )
        .unwrap();
    (store, healthy.id)
}

fn row(store: &Store, id: &str) -> (String, i64, Option<i64>) {
    store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT schedule_state,version,next_due_at_ms FROM loops WHERE id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap()
}

#[test]
fn a_scan_reads_a_bounded_number_of_damaged_rows_and_never_writes() {
    let (store, _) = store_with_corrupt_rows_ahead_of_a_healthy_loop();
    let before = row(&store, "corrupt-00");

    let found = store.scan_due_loops("user-1", 20, 1).unwrap();

    assert!(
        found.schedules.is_empty(),
        "the healthy Loop is past the bound"
    );
    assert_eq!(found.unreadable.len(), 64, "limit 1 scans max(4, 64) rows");
    assert_eq!(row(&store, "corrupt-00"), before, "scanning is read-only");
}

#[test]
fn deferring_unreadable_loops_unblocks_healthy_ones_and_leaves_the_rows_as_found() {
    let (store, healthy) = store_with_corrupt_rows_ahead_of_a_healthy_loop();
    let before = row(&store, "corrupt-00");
    let unreadable = store.scan_due_loops("user-1", 20, 1).unwrap().unreadable;

    store
        .defer_unreadable_loops("user-1", &unreadable, 1_000_000)
        .unwrap();

    let due = store.due_loops("user-1", 20, 1).unwrap();
    assert_eq!(due.len(), 1);
    assert_eq!(due[0].loop_id, healthy);
    let after = row(&store, "corrupt-00");
    assert_eq!(
        (&after.0, after.1),
        (&before.0, before.1),
        "state and version untouched"
    );
    assert_eq!(after.2, Some(1_000_000));
    // Rows outside the scan bound are not touched.
    assert_eq!(row(&store, "corrupt-69").2, Some(1));
}

#[test]
fn deferral_is_scoped_to_the_owner() {
    let (store, _) = store_with_corrupt_rows_ahead_of_a_healthy_loop();
    store
        .defer_unreadable_loops("someone-else", &["corrupt-00".to_string()], 1_000_000)
        .unwrap();
    assert_eq!(row(&store, "corrupt-00").2, Some(1));
}
