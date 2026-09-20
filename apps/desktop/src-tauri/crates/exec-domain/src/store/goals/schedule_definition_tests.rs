use super::*;
use crate::goal::schedule::{Schedule, ScheduleState, ALL_WEEKDAYS};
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
        local_time: "09:30".into(),
        weekdays: ALL_WEEKDAYS,
        timezone: "UTC".into(),
    }
}

#[test]
fn scheduled_goal_creation_commits_the_definition_and_schedule_together() {
    let store = fixture();
    let stored = store
        .create_scheduled_goal(&CreateScheduledGoal {
            id: "goal-schedule-1",
            user_id: "user-1",
            organization_id: "",
            repository_id: "repository-1",
            title: "Reliability sweep",
            objective: "Inspect the service for reliability gaps.",
            schedule: &schedule(),
            max_run_seconds: 3_600,
            state: ScheduleState::Enabled,
            now_ms: 1_700_000_000_000,
        })
        .unwrap();

    assert_eq!(stored.goal_id, "goal-schedule-1");
    assert_eq!(stored.version, 1);
    let goal = store.goal("user-1", "goal-schedule-1").unwrap().unwrap();
    assert_eq!(goal.origin, GoalOrigin::Schedule);
    assert_eq!(goal.key.as_str(), "EXE-1");
}

#[test]
fn invalid_schedule_definition_does_not_leave_an_unscheduled_goal() {
    let store = fixture();
    let result = store.create_scheduled_goal(&CreateScheduledGoal {
        id: "goal-schedule-invalid",
        user_id: "user-1",
        organization_id: "",
        repository_id: "repository-1",
        title: "Reliability sweep",
        objective: "Inspect the service for reliability gaps.",
        schedule: &schedule(),
        max_run_seconds: 59,
        state: ScheduleState::Enabled,
        now_ms: 1_700_000_000_000,
    });

    assert!(result.is_err());
    assert!(store
        .goal("user-1", "goal-schedule-invalid")
        .unwrap()
        .is_none());
}
