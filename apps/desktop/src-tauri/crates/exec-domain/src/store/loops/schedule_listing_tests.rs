use super::*;
use crate::loops::schedule::{Schedule, ScheduleState, ALL_WEEKDAYS};
use crate::store::Store;

const NOW_MS: i64 = 1_700_000_000_000;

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
fn schedule_definition_list_is_owner_scoped_and_org_less() {
    let store = fixture();
    store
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
            now_ms: NOW_MS,
        })
        .unwrap();

    let definitions = store.loop_schedule_definitions("user-1").unwrap();

    assert_eq!(definitions.len(), 1);
    assert_eq!(definitions[0].loop_id, "loop-schedule-1");
    assert_eq!(definitions[0].repository_name, "Exec");
    assert_eq!(definitions[0].state, ScheduleState::Enabled);
    let payload = serde_json::to_value(&definitions[0]).unwrap();
    assert!(payload.get("latestRun").is_none());
    assert!(payload.get("workers").is_none());
    assert_eq!(payload["schedule"]["times"], serde_json::json!(["09:30"]));
}

#[test]
fn corrupt_persisted_row_does_not_hide_healthy_loop_definitions() {
    let store = fixture();
    store
        .create_loop(&CreateLoop {
            settings: Default::default(),
            id: "loop-healthy",
            user_id: "user-1",
            organization_id: "",
            repository_id: "repository-1",
            name: "Healthy sweep",
            goal: "Inspect the service.",
            schedule: &schedule(),
            time_limit_seconds: 3_600,
            state: ScheduleState::Enabled,
            now_ms: NOW_MS,
        })
        .unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "INSERT INTO loops(
               id,user_id,organization_id,repository_id,slug,name,goal,
               schedule_json,schedule_state,time_limit_seconds,next_due_at_ms,
               created_at_ms,updated_at_ms
             ) VALUES('loop-corrupt','user-1','','repository-1','corrupt-loop','Corrupt','Broken','not-json','enabled',3600,1,?1,?1)",
            rusqlite::params![NOW_MS + 10],
        )
        .unwrap();

    let definitions = store.loop_schedule_definitions("user-1").unwrap();
    assert_eq!(definitions.len(), 1);
    assert_eq!(definitions[0].loop_id, "loop-healthy");
}
