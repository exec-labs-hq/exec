use rusqlite::params;

use super::*;
use crate::goal::schedule::{Schedule, ScheduleState, ALL_WEEKDAYS};
use crate::goal::GoalSlug;
use crate::store::Store;

type ScheduleFields = (
    Option<String>,
    Option<String>,
    Option<i64>,
    Option<i64>,
    Option<i64>,
);

fn fixture() -> Store {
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

fn create_goal(store: &Store, id: &str, now_ms: i64) -> GoalRecord {
    let slug = GoalSlug::parse(&format!("goal-{id}")).unwrap();
    store
        .create_goal(&CreateGoal {
            id,
            user_id: "user-1",
            organization_id: "",
            repository_id: "repository-1",
            slug: &slug,
            title: "Improve reliability",
            objective: "Make the service resilient.",
            origin: GoalOrigin::Schedule,
            now_ms,
        })
        .unwrap()
}

fn schedule() -> Schedule {
    Schedule {
        local_time: "09:30".into(),
        weekdays: ALL_WEEKDAYS,
        timezone: "UTC".into(),
    }
}

#[test]
fn setting_a_schedule_persists_validated_json_and_a_future_due_time() {
    let store = fixture();
    let created = create_goal(&store, "one", 1_700_000_000_000);
    assert!(store
        .set_goal_schedule(
            "user-1",
            &created.id,
            GoalScheduleUpdate {
                expected_version: created.version,
                schedule: &schedule(),
                state: ScheduleState::Enabled,
                max_run_seconds: 59,
                now_ms: 1_700_000_000_000,
            },
        )
        .is_err());
    let configured = store
        .set_goal_schedule(
            "user-1",
            &created.id,
            GoalScheduleUpdate {
                expected_version: created.version,
                schedule: &schedule(),
                state: ScheduleState::Enabled,
                max_run_seconds: 3_600,
                now_ms: 1_700_000_000_000,
            },
        )
        .unwrap();

    assert_eq!(configured.schedule, schedule());
    assert_eq!(configured.state, ScheduleState::Enabled);
    assert_eq!(configured.max_run_seconds, 3_600);
    assert!(configured.next_due_at_ms.unwrap() > 1_700_000_000_000);
    assert_eq!(configured.schedule_cursor_ms, None);
    assert_eq!(configured.version, created.version + 1);
    assert_eq!(
        store.goal_schedule("user-1", &created.id).unwrap(),
        Some(configured)
    );
}

#[test]
fn an_empty_objective_is_refused_before_a_schedule_can_be_enabled() {
    let store = fixture();
    let created = create_goal(&store, "objective", 1_700_000_000_000);
    let error = store
        .update_goal(
            "user-1",
            &created.id,
            created.version,
            &GoalPatch {
                title: None,
                objective: Some(" \n "),
                priority: None,
            },
            1_700_000_000_001,
        )
        .expect_err("an empty objective cannot become a scheduled definition");
    assert_eq!(error, "Goal objective is not valid.");
}

#[test]
fn paused_schedules_are_not_due_and_clearing_removes_every_schedule_field() {
    let store = fixture();
    let created = create_goal(&store, "one", 1_700_000_000_000);
    let paused = store
        .set_goal_schedule(
            "user-1",
            &created.id,
            GoalScheduleUpdate {
                expected_version: created.version,
                schedule: &schedule(),
                state: ScheduleState::Paused,
                max_run_seconds: 3_600,
                now_ms: 1_700_000_000_000,
            },
        )
        .unwrap();

    assert_eq!(paused.next_due_at_ms, None);
    assert!(store
        .due_scheduled_goals("user-1", i64::MAX, 100)
        .unwrap()
        .is_empty());

    let cleared = store
        .clear_goal_schedule("user-1", &created.id, paused.version, 1_700_000_000_001)
        .unwrap();
    assert_eq!(cleared.version, paused.version + 1);
    assert!(store
        .goal_schedule("user-1", &created.id)
        .unwrap()
        .is_none());
    let fields: ScheduleFields = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT schedule_json,schedule_state,schedule_max_run_seconds,
                    next_due_at_ms,schedule_cursor_ms
             FROM goals WHERE id=?1",
            [&created.id],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
        )
        .unwrap();
    assert_eq!(fields, (None, None, None, None, None));
}

#[test]
fn due_reads_are_owner_scoped_ordered_and_hard_capped() {
    let store = fixture();
    let first = create_goal(&store, "first", 1_700_000_000_000);
    let second = create_goal(&store, "second", 1_700_000_000_000);
    let first = store
        .set_goal_schedule(
            "user-1",
            &first.id,
            GoalScheduleUpdate {
                expected_version: first.version,
                schedule: &schedule(),
                state: ScheduleState::Enabled,
                max_run_seconds: 3_600,
                now_ms: 1_700_000_000_000,
            },
        )
        .unwrap();
    let second = store
        .set_goal_schedule(
            "user-1",
            &second.id,
            GoalScheduleUpdate {
                expected_version: second.version,
                schedule: &schedule(),
                state: ScheduleState::Enabled,
                max_run_seconds: 3_600,
                now_ms: 1_700_000_000_000,
            },
        )
        .unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE goals SET next_due_at_ms=?2 WHERE id=?1",
            params![&first.goal_id, 20_i64],
        )
        .unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE goals SET next_due_at_ms=?2 WHERE id=?1",
            params![&second.goal_id, 10_i64],
        )
        .unwrap();

    let due = store.due_scheduled_goals("user-1", 20, 10_000).unwrap();
    assert_eq!(due.len(), 2);
    assert_eq!(due[0].goal_id, second.goal_id);
    assert_eq!(due[1].goal_id, first.goal_id);
    assert!(store
        .set_goal_schedule(
            "another-user",
            &first.goal_id,
            GoalScheduleUpdate {
                expected_version: first.version,
                schedule: &schedule(),
                state: ScheduleState::Enabled,
                max_run_seconds: 3_600,
                now_ms: 1_700_000_000_000,
            },
        )
        .is_err());
}
