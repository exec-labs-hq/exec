use rusqlite::params;

use super::*;
use crate::loops::schedule::{Schedule, ScheduleState, ALL_WEEKDAYS};
use crate::loops::LoopSlug;
use crate::store::Store;

pub(super) fn fixture() -> Store {
    let store = Store::open_in_memory().unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "
             INSERT INTO users(id,email,updated_at,last_seen_at)
             VALUES('user-1','person@example.test',1,1);
             INSERT INTO repositories(
               id,user_id,name,origin,path,base_branch,created_at,updated_at
             ) VALUES('repository-1','user-1','Exec','local','/tmp/exec','main',1,1);",
        )
        .unwrap();
    store
}

pub(super) fn create_unscheduled_loop(store: &Store, id: &str, now_ms: i64) -> LoopRecord {
    let slug = LoopSlug::parse(&format!("loop-{id}")).unwrap();
    store
        .create_unscheduled_loop(&CreateUnscheduledLoop {
            id,
            user_id: "user-1",
            organization_id: "",
            repository_id: "repository-1",
            slug: &slug,
            name: "Improve reliability",
            goal: "Make the service resilient.",
            now_ms,
        })
        .unwrap()
}

pub(super) fn schedule() -> Schedule {
    Schedule {
        times: vec!["09:30".into()],
        weekdays: ALL_WEEKDAYS,
        timezone: "UTC".into(),
    }
}

#[test]
fn setting_a_schedule_persists_validated_json_and_a_future_due_time() {
    let store = fixture();
    let created = create_unscheduled_loop(&store, "one", 1_700_000_000_000);
    assert!(store
        .set_loop_schedule(
            "user-1",
            &created.id,
            LoopScheduleUpdate {
                settings: Default::default(),
                expected_version: created.version,
                schedule: &schedule(),
                state: ScheduleState::Enabled,
                time_limit_seconds: 59,
                now_ms: 1_700_000_000_000,
            },
        )
        .is_err());
    let configured = store
        .set_loop_schedule(
            "user-1",
            &created.id,
            LoopScheduleUpdate {
                settings: Default::default(),
                expected_version: created.version,
                schedule: &schedule(),
                state: ScheduleState::Enabled,
                time_limit_seconds: 3_600,
                now_ms: 1_700_000_000_000,
            },
        )
        .unwrap();

    assert_eq!(configured.schedule, schedule());
    assert_eq!(configured.state, ScheduleState::Enabled);
    assert_eq!(configured.time_limit_seconds, 3_600);
    assert!(configured.next_due_at_ms.unwrap() > 1_700_000_000_000);
    assert_eq!(configured.schedule_cursor_ms, None);
    assert_eq!(configured.version, created.version + 1);
    assert_eq!(
        store.loop_schedule("user-1", &created.id).unwrap(),
        Some(configured)
    );
}

#[test]
fn due_reads_are_owner_scoped_ordered_and_hard_capped() {
    let store = fixture();
    let first = create_unscheduled_loop(&store, "first", 1_700_000_000_000);
    let second = create_unscheduled_loop(&store, "second", 1_700_000_000_000);
    let first = store
        .set_loop_schedule(
            "user-1",
            &first.id,
            LoopScheduleUpdate {
                settings: Default::default(),
                expected_version: first.version,
                schedule: &schedule(),
                state: ScheduleState::Enabled,
                time_limit_seconds: 3_600,
                now_ms: 1_700_000_000_000,
            },
        )
        .unwrap();
    let second = store
        .set_loop_schedule(
            "user-1",
            &second.id,
            LoopScheduleUpdate {
                settings: Default::default(),
                expected_version: second.version,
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
            "UPDATE loops SET next_due_at_ms=?2 WHERE id=?1",
            params![&first.loop_id, 20_i64],
        )
        .unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE loops SET next_due_at_ms=?2 WHERE id=?1",
            params![&second.loop_id, 10_i64],
        )
        .unwrap();

    let due = store.due_loops("user-1", 20, 10_000).unwrap();
    assert_eq!(due.len(), 2);
    assert_eq!(due[0].loop_id, second.loop_id);
    assert_eq!(due[1].loop_id, first.loop_id);
    assert!(store
        .set_loop_schedule(
            "another-user",
            &first.loop_id,
            LoopScheduleUpdate {
                settings: Default::default(),
                expected_version: first.version,
                schedule: &schedule(),
                state: ScheduleState::Enabled,
                time_limit_seconds: 3_600,
                now_ms: 1_700_000_000_000,
            },
        )
        .is_err());
}

#[test]
fn paused_schedules_are_not_due() {
    let store = fixture();
    let created = create_unscheduled_loop(&store, "one", 1_700_000_000_000);
    let paused = store
        .set_loop_schedule(
            "user-1",
            &created.id,
            LoopScheduleUpdate {
                settings: Default::default(),
                expected_version: created.version,
                schedule: &schedule(),
                state: ScheduleState::Paused,
                time_limit_seconds: 3_600,
                now_ms: 1_700_000_000_000,
            },
        )
        .unwrap();

    assert_eq!(paused.next_due_at_ms, None);
    assert!(store.due_loops("user-1", i64::MAX, 100).unwrap().is_empty());
}

#[test]
fn corrupt_persisted_row_does_not_block_or_starve_healthy_due_loops() {
    let store = fixture();
    let healthy = create_unscheduled_loop(&store, "healthy", 1_700_000_000_000);
    let healthy = store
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
            "INSERT INTO loops(
               id,user_id,organization_id,repository_id,slug,name,goal,
               schedule_json,schedule_state,time_limit_seconds,next_due_at_ms,
               created_at_ms,updated_at_ms
             ) VALUES('corrupt-1','user-1','','repository-1','corrupt-loop','Broken','Broken','{\"times\":[]}','enabled',3600,1,1,1)",
            [],
        )
        .unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE loops SET next_due_at_ms=20 WHERE id=?1",
            params![&healthy.loop_id],
        )
        .unwrap();

    let due = store.due_loops("user-1", 20, 1).unwrap();
    assert_eq!(due.len(), 1);
    assert_eq!(due[0].loop_id, healthy.loop_id);
}
