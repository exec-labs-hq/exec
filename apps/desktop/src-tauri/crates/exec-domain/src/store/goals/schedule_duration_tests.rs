use super::*;
use crate::goal::schedule::{Schedule, ScheduleState, ALL_WEEKDAYS};
use crate::goal::GoalSlug;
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

fn create_goal(store: &Store, id: &str) -> GoalRecord {
    let slug = GoalSlug::parse(&format!("goal-{id}")).unwrap();
    store
        .create_goal(&CreateGoal {
            id,
            user_id: "user-1",
            organization_id: "",
            repository_id: "repository-1",
            slug: &slug,
            title: "Reliability sweep",
            objective: "Inspect the service for reliability gaps.",
            origin: GoalOrigin::Schedule,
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
            .create_scheduled_goal(&CreateScheduledGoal {
                id: "scheduled-goal",
                user_id: "user-1",
                organization_id: "",
                repository_id: "repository-1",
                title: "Reliability sweep",
                objective: "Inspect the service for reliability gaps.",
                schedule: &schedule,
                max_run_seconds: DAILY_SECONDS,
                state: ScheduleState::Enabled,
                now_ms: NOW_MS,
            })
            .unwrap_err(),
        "Goal schedule duration is not valid."
    );
    assert!(store.goal("user-1", "scheduled-goal").unwrap().is_none());

    let goal = create_goal(&store, "mutable-goal");
    assert_eq!(
        store
            .set_goal_schedule(
                "user-1",
                &goal.id,
                GoalScheduleUpdate {
                    expected_version: goal.version,
                    schedule: &schedule,
                    state: ScheduleState::Enabled,
                    max_run_seconds: DAILY_SECONDS,
                    now_ms: NOW_MS,
                },
            )
            .unwrap_err(),
        "Goal schedule duration is not valid."
    );
    assert!(store.goal_schedule("user-1", &goal.id).unwrap().is_none());

    let scheduled = store
        .set_goal_schedule(
            "user-1",
            &goal.id,
            GoalScheduleUpdate {
                expected_version: goal.version,
                schedule: &schedule,
                state: ScheduleState::Enabled,
                max_run_seconds: 3_600,
                now_ms: NOW_MS,
            },
        )
        .unwrap();
    assert_eq!(
        store
            .update_scheduled_goal_definition(
                "user-1",
                &goal.id,
                scheduled.version,
                "Changed title",
                "Inspect the service for reliability gaps.",
                &schedule,
                ScheduleState::Enabled,
                DAILY_SECONDS,
                NOW_MS + 1,
            )
            .unwrap_err(),
        "Goal schedule duration is not valid."
    );
    assert_eq!(
        store.goal_schedule("user-1", &goal.id).unwrap().unwrap(),
        scheduled
    );
}
