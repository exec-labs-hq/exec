use super::*;
use crate::loops::schedule::{Schedule, ScheduleState, ALL_WEEKDAYS};
use crate::store::Store;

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

fn schedule() -> Schedule {
    Schedule {
        times: vec!["09:30".into()],
        weekdays: ALL_WEEKDAYS,
        timezone: "UTC".into(),
    }
}

#[test]
fn scheduled_loop_creation_commits_the_definition_and_schedule_together() {
    let store = fixture();
    let stored = store
        .create_loop(&CreateLoop {
            settings: Default::default(),
            id: "loop-schedule-1",
            user_id: "user-1",
            organization_id: "",
            repository_id: "repository-1",
            name: "Reliability sweep",
            goal: "Inspect the service for reliability gaps.",
            schedule: &schedule(),
            time_limit_seconds: 3_600,
            state: ScheduleState::Enabled,
            now_ms: 1_700_000_000_000,
        })
        .unwrap();

    assert_eq!(stored.loop_id, "loop-schedule-1");
    assert_eq!(stored.version, 1);
    let loop_record = store
        .loop_by_id("user-1", "loop-schedule-1")
        .unwrap()
        .unwrap();
    assert_eq!(loop_record.id, "loop-schedule-1");
}

#[test]
fn invalid_schedule_definition_does_not_leave_an_unscheduled_loop() {
    let store = fixture();
    let result = store.create_loop(&CreateLoop {
        settings: Default::default(),
        id: "loop-schedule-invalid",
        user_id: "user-1",
        organization_id: "",
        repository_id: "repository-1",
        name: "Reliability sweep",
        goal: "Inspect the service for reliability gaps.",
        schedule: &schedule(),
        time_limit_seconds: 59,
        state: ScheduleState::Enabled,
        now_ms: 1_700_000_000_000,
    });

    assert!(result.is_err());
    assert!(store
        .loop_by_id("user-1", "loop-schedule-invalid")
        .unwrap()
        .is_none());
}
