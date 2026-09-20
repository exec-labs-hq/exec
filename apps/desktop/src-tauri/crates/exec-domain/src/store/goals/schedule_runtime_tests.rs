use super::*;
use crate::goal::schedule::{Schedule, ScheduleState, ALL_WEEKDAYS};
use crate::goal::GoalSlug;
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
             ) VALUES('thread-1','repository-1','user-1','Thread',1,1,1,'main','/tmp/exec-thread');",
        )
        .unwrap();
    store
}

fn admitted_run(store: &Store) -> RunRecord {
    let slug = GoalSlug::parse("scheduled-runtime").unwrap();
    let goal = store
        .create_goal(&CreateGoal {
            id: "goal-1",
            user_id: "user-1",
            organization_id: "org-1",
            repository_id: "repository-1",
            slug: &slug,
            title: "Run checks",
            objective: "Check the repository.",
            origin: GoalOrigin::Schedule,
            now_ms: 1_700_000_000_000,
        })
        .unwrap();
    let schedule = Schedule {
        local_time: "09:30".into(),
        weekdays: ALL_WEEKDAYS,
        timezone: "UTC".into(),
    };
    let configured = store
        .set_goal_schedule(
            "user-1",
            &goal.id,
            GoalScheduleUpdate {
                expected_version: goal.version,
                schedule: &schedule,
                state: ScheduleState::Enabled,
                max_run_seconds: 3_600,
                now_ms: 1_700_000_000_000,
            },
        )
        .unwrap();
    match store
        .admit_scheduled_goal(
            "user-1",
            &goal.id,
            configured.next_due_at_ms.unwrap(),
            1_700_100_000_000,
        )
        .unwrap()
    {
        GoalScheduleAdmission::Admitted(run) => run,
        _ => panic!("configured Goal should admit a Run"),
    }
}

#[test]
fn admission_records_missed_occurrences_with_its_current_decision() {
    const DAY_MS: i64 = 24 * 60 * 60 * 1_000;

    let store = fixture();
    let slug = GoalSlug::parse("missed-occurrences").unwrap();
    let goal = store
        .create_goal(&CreateGoal {
            id: "goal-missed",
            user_id: "user-1",
            organization_id: "org-1",
            repository_id: "repository-1",
            slug: &slug,
            title: "Record missed occurrences",
            objective: "Record scheduler availability.",
            origin: GoalOrigin::Schedule,
            now_ms: 1_700_000_000_000,
        })
        .unwrap();
    let configured = store
        .set_goal_schedule(
            "user-1",
            &goal.id,
            GoalScheduleUpdate {
                expected_version: goal.version,
                schedule: &Schedule {
                    local_time: "09:30".into(),
                    weekdays: ALL_WEEKDAYS,
                    timezone: "UTC".into(),
                },
                state: ScheduleState::Enabled,
                max_run_seconds: 3_600,
                now_ms: 1_700_000_000_000,
            },
        )
        .unwrap();
    let scheduled_for_ms = configured.next_due_at_ms.unwrap();
    let misses = [
        MissedGoalOccurrence {
            occurrence_ms: Some(scheduled_for_ms - DAY_MS),
            reason: GoalScheduleSkipReason::ExecUnavailable,
        },
        MissedGoalOccurrence {
            occurrence_ms: None,
            reason: GoalScheduleSkipReason::NonexistentLocalTime,
        },
    ];

    let run = match store
        .admit_scheduled_goal_occurrence(
            "user-1",
            &goal.id,
            scheduled_for_ms,
            &misses,
            Some(scheduled_for_ms + DAY_MS),
            scheduled_for_ms + 1,
        )
        .unwrap()
    {
        GoalScheduleAdmission::Admitted(run) => run,
        _ => panic!("the configured Goal should admit a Run"),
    };
    let decisions: Vec<(Option<i64>, String, String, Option<String>)> = {
        let connection = store.lock_connection().unwrap();
        let mut statement = connection
            .prepare(
                "SELECT occurrence_ms,decision,reason_code,run_id
                 FROM goal_schedule_decisions WHERE goal_id=?1 ORDER BY id",
            )
            .unwrap();
        statement
            .query_map([&goal.id], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
            })
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap()
    };

    assert_eq!(
        decisions,
        vec![
            (
                Some(scheduled_for_ms - DAY_MS),
                "skipped".into(),
                "exec_unavailable".into(),
                None,
            ),
            (
                None,
                "skipped".into(),
                "nonexistent_local_time".into(),
                None,
            ),
            (
                Some(scheduled_for_ms),
                "admitted".into(),
                "admitted".into(),
                Some(run.id),
            ),
        ]
    );
}

#[test]
fn schedule_availability_never_moves_backwards() {
    let store = fixture();

    assert_eq!(
        store.record_schedule_availability("user-1", 100).unwrap(),
        None
    );
    assert_eq!(
        store.record_schedule_availability("user-1", 90).unwrap(),
        Some(100)
    );
    assert_eq!(
        store.record_schedule_availability("user-1", 110).unwrap(),
        Some(100)
    );
    let observed: i64 = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT observed_at_ms FROM goal_schedule_availability WHERE user_id='user-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(observed, 110);
}

#[test]
fn fenced_job_failure_settles_once_and_queues_one_notification() {
    let store = fixture();
    let run = admitted_run(&store);
    let now_ms = run.created_at_ms + 1;
    let claimed = store
        .claim_run_job("user-1", "worker-1", now_ms)
        .unwrap()
        .unwrap();

    assert_eq!(claimed.run.id, run.id);
    assert!(store
        .fail_run_job(
            "user-1",
            &run.id,
            "worker-1",
            claimed.fence,
            "setup_failed",
            now_ms + 1,
        )
        .unwrap());
    assert!(!store
        .fail_run_job(
            "user-1",
            &run.id,
            "worker-1",
            claimed.fence,
            "stale",
            now_ms + 2,
        )
        .unwrap());

    let notices = store.claim_run_notifications("user-1", now_ms + 1).unwrap();
    assert_eq!(notices.len(), 1);
    assert_eq!(notices[0].run_id, run.id);
    assert_eq!(notices[0].goal_id, "goal-1");
}
