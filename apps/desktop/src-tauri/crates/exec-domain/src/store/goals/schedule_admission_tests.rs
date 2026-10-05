use super::*;
use crate::goal::schedule::{Schedule, ScheduleState, ALL_WEEKDAYS};
use crate::goal::{GoalSlug, RunPhase};
use crate::store::runs::{RunRecord, RunTrigger};
use crate::store::Store;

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
             ) VALUES('repository-1','user-1','Exec','local','/tmp/exec','main',1,1);
             INSERT INTO threads(
               id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path
             ) VALUES('thread-1','repository-1','user-1','Thread',10,1,1,'main','/tmp/exec-thread');",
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

fn configured_goal(store: &Store) -> GoalSchedule {
    let slug = GoalSlug::parse("scheduled-reliability").unwrap();
    let goal = store
        .create_goal(&CreateGoal {
            id: "goal-1",
            user_id: "user-1",
            organization_id: "",
            repository_id: "repository-1",
            slug: &slug,
            title: "Improve reliability",
            objective: "Make the service resilient.",
            now_ms: 1_700_000_000_000,
        })
        .unwrap();
    store
        .set_goal_schedule(
            "user-1",
            &goal.id,
            GoalScheduleUpdate {
                expected_version: goal.version,
                schedule: &schedule(),
                state: ScheduleState::Enabled,
                max_run_seconds: 3_600,
                now_ms: 1_700_000_000_000,
            },
        )
        .unwrap()
}

fn admitted_run(outcome: GoalScheduleAdmission) -> RunRecord {
    match outcome {
        GoalScheduleAdmission::Admitted(run) => run,
        _ => panic!("scheduled Goal should have admitted a Run"),
    }
}

#[test]
fn scheduled_admission_creates_one_planning_run_and_queued_job() {
    let store = fixture();
    let goal = configured_goal(&store);
    let scheduled_for_ms = goal.next_due_at_ms.unwrap();

    let run = admitted_run(
        store
            .admit_scheduled_goal(
                "user-1",
                &goal.goal_id,
                scheduled_for_ms,
                scheduled_for_ms + 1,
            )
            .unwrap(),
    );

    assert_eq!(run.trigger, RunTrigger::Schedule);
    assert_eq!(run.phase, RunPhase::Queued);
    assert_eq!(run.thread_id.as_deref(), Some("thread-1"));
    assert_eq!(run.max_run_seconds, 3_600);
    let persisted: (String, i64, i64, i64) = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT state,attempt,fence,not_before_ms FROM run_jobs WHERE run_id=?1",
            [&run.id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .unwrap();
    assert_eq!(persisted, ("queued".into(), 0, 0, scheduled_for_ms + 1));
    let schedule = store
        .goal_schedule("user-1", &goal.goal_id)
        .unwrap()
        .unwrap();
    assert_eq!(schedule.schedule_cursor_ms, Some(scheduled_for_ms));
    assert!(schedule.next_due_at_ms.unwrap() > scheduled_for_ms);
}

#[test]
fn duplicate_activation_returns_the_existing_run_when_the_clock_moves_back() {
    let store = fixture();
    let goal = configured_goal(&store);
    let scheduled_for_ms = goal.next_due_at_ms.unwrap();
    let first = admitted_run(
        store
            .admit_scheduled_goal(
                "user-1",
                &goal.goal_id,
                scheduled_for_ms,
                scheduled_for_ms + 1,
            )
            .unwrap(),
    );

    let repeated = store
        .admit_scheduled_goal(
            "user-1",
            &goal.goal_id,
            scheduled_for_ms,
            scheduled_for_ms - 3_600_000,
        )
        .unwrap();
    let existing = match repeated {
        GoalScheduleAdmission::Existing(run) => run,
        _ => panic!("the same occurrence must be idempotent"),
    };

    assert_eq!(existing.id, first.id);
    let counts: (i64, i64) = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT
               (SELECT COUNT(*) FROM runs WHERE goal_id='goal-1'),
               (SELECT COUNT(*) FROM goal_schedule_decisions WHERE goal_id='goal-1')",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(counts, (1, 1));
}

#[test]
fn missing_active_repository_thread_is_skipped_without_fabrication() {
    let store = fixture();
    let goal = configured_goal(&store);
    let scheduled_for_ms = goal.next_due_at_ms.unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE threads SET state='archived' WHERE id='thread-1'",
            [],
        )
        .unwrap();

    let outcome = store
        .admit_scheduled_goal(
            "user-1",
            &goal.goal_id,
            scheduled_for_ms,
            scheduled_for_ms + 1,
        )
        .unwrap();

    assert_eq!(
        outcome,
        GoalScheduleAdmission::Skipped(GoalScheduleSkipReason::NoActiveRepositoryThread)
    );
    let facts: (i64, String, String) = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT
               (SELECT COUNT(*) FROM runs WHERE goal_id='goal-1'),
               (SELECT decision FROM goal_schedule_decisions WHERE goal_id='goal-1'),
               (SELECT reason_code FROM goal_schedule_decisions WHERE goal_id='goal-1')",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(
        facts,
        (0, "skipped".into(), "no_active_repository_thread".into())
    );
}

#[test]
fn skipped_schedule_decisions_are_retained_with_a_fixed_bound() {
    const DAY_MS: i64 = 24 * 60 * 60 * 1_000;

    let store = fixture();
    let goal = configured_goal(&store);
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE threads SET state='archived' WHERE id='thread-1'",
            [],
        )
        .unwrap();
    let first_occurrence = goal.next_due_at_ms.unwrap();
    for offset in 0..=50 {
        let occurrence = first_occurrence + (offset * DAY_MS);
        assert_eq!(
            store
                .admit_scheduled_goal("user-1", &goal.goal_id, occurrence, occurrence + 1)
                .unwrap(),
            GoalScheduleAdmission::Skipped(GoalScheduleSkipReason::NoActiveRepositoryThread)
        );
    }

    let count: i64 = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM goal_schedule_decisions WHERE goal_id='goal-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(count, 50);
}
