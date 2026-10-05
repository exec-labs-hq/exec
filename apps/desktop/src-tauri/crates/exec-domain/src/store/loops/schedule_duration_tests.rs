use super::*;
use crate::loops::schedule::{Schedule, ScheduleState, ALL_WEEKDAYS};
use crate::loops::LoopSlug;
use crate::store::Store;

const NOW_MS: i64 = 1_700_000_000_000;
const DAILY_SECONDS: i64 = 24 * 60 * 60;

fn fixture() -> Store {
    let store = Store::open_in_memory().unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at)
               VALUES('user-1','person@example.test',1,1);
             INSERT INTO repositories(
               id,user_id,name,origin,path,base_branch,created_at,updated_at
             ) VALUES('repository-1','user-1','Exec','local','/tmp/exec','main',1,1);",
        )
        .unwrap();
    store
}

fn daily_schedule() -> Schedule {
    Schedule {
        local_time: "09:30".into(),
        weekdays: ALL_WEEKDAYS,
        timezone: "UTC".into(),
    }
}

fn create_unscheduled_loop(store: &Store, id: &str) -> LoopRecord {
    let slug = LoopSlug::parse(&format!("loop-{id}")).unwrap();
    store
        .create_unscheduled_loop(&CreateUnscheduledLoop {
            id,
            user_id: "user-1",
            organization_id: "",
            repository_id: "repository-1",
            slug: &slug,
            name: "Reliability sweep",
            goal: "Inspect the service for reliability gaps.",
            now_ms: NOW_MS,
        })
        .unwrap()
}

#[test]
fn recurrence_duration_is_enforced_at_every_durable_definition_boundary() {
    let store = fixture();
    let schedule = daily_schedule();

    assert_eq!(
        store
            .create_loop(&CreateLoop {
                id: "scheduled-goal",
                user_id: "user-1",
                organization_id: "",
                repository_id: "repository-1",
                name: "Reliability sweep",
                goal: "Inspect the service for reliability gaps.",
                schedule: &schedule,
                time_limit_seconds: DAILY_SECONDS,
                state: ScheduleState::Enabled,
                now_ms: NOW_MS,
            })
            .unwrap_err(),
        "Loop schedule duration is not valid."
    );
    assert!(store
        .loop_by_id("user-1", "scheduled-goal")
        .unwrap()
        .is_none());

    let loop_record = create_unscheduled_loop(&store, "mutable-goal");
    assert_eq!(
        store
            .set_loop_schedule(
                "user-1",
                &loop_record.id,
                LoopScheduleUpdate {
                    expected_version: loop_record.version,
                    schedule: &schedule,
                    state: ScheduleState::Enabled,
                    time_limit_seconds: DAILY_SECONDS,
                    now_ms: NOW_MS,
                },
            )
            .unwrap_err(),
        "Loop schedule duration is not valid."
    );
    assert!(store
        .loop_schedule("user-1", &loop_record.id)
        .unwrap()
        .is_none());

    let scheduled = store
        .set_loop_schedule(
            "user-1",
            &loop_record.id,
            LoopScheduleUpdate {
                expected_version: loop_record.version,
                schedule: &schedule,
                state: ScheduleState::Enabled,
                time_limit_seconds: 3_600,
                now_ms: NOW_MS,
            },
        )
        .unwrap();
    assert_eq!(
        store
            .update_loop_definition(
                "user-1",
                &loop_record.id,
                scheduled.version,
                "Changed title",
                "Inspect the service for reliability gaps.",
                &schedule,
                ScheduleState::Enabled,
                DAILY_SECONDS,
                NOW_MS + 1,
            )
            .unwrap_err(),
        "Loop schedule duration is not valid."
    );
    assert_eq!(
        store
            .loop_schedule("user-1", &loop_record.id)
            .unwrap()
            .unwrap(),
        scheduled
    );
}
