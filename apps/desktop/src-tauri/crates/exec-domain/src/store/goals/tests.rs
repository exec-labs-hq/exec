use rusqlite::params;

use super::*;
use crate::goal::{GoalSlug, RunPhase};
use crate::store::Store;

fn fixture() -> Store {
    let store = Store::open_in_memory().unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "\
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

fn create_goal(store: &Store, id: &str) -> GoalRecord {
    let slug = GoalSlug::parse("reliability").unwrap();
    store
        .create_goal(&CreateGoal {
            id,
            user_id: "user-1",
            organization_id: "org_1",
            repository_id: "repository-1",
            slug: &slug,
            title: "Improve reliability",
            objective: "Make the service resilient.",
            origin: GoalOrigin::Chat,
            now_ms: 10,
        })
        .unwrap()
}

#[test]
fn creates_a_goal_with_a_repository_scoped_key() {
    let store = fixture();
    let created = create_goal(&store, "goal-1");

    assert_eq!(created.key.as_str(), "EXE-1");
    assert_eq!(store.goal("user-1", "goal-1").unwrap(), Some(created));
}

#[test]
fn a_run_attaches_to_its_goal_and_archiving_keeps_both() {
    let store = fixture();
    create_goal(&store, "goal-1");
    store
        .create_run(&NewRun {
            id: "run-1",
            goal_id: "goal-1",
            user_id: "user-1",
            thread_id: "thread-1",
            parent_conversation_id: None,
            trigger: RunTrigger::Chat,
            phase: RunPhase::NeedsHuman,
            brief_snapshot: "Improve reliability",
            max_run_seconds: 60,
            report_timestamp_ms: 11,
            now_ms: 11,
        })
        .unwrap();
    let detail = store
        .goal_detail("user-1", "goal-1", None, 10)
        .unwrap()
        .unwrap();
    assert_eq!(detail.runs.items[0].id, "run-1");
    assert_eq!(detail.runs.items[0].phase, RunPhase::NeedsHuman);

    let version = detail.goal.version;
    assert!(store
        .archive_goal("user-1", "goal-1", version, 12)
        .unwrap()
        .archived_at_ms
        .is_some());
    let archived = store
        .goal_detail("user-1", "goal-1", None, 10)
        .unwrap()
        .unwrap();
    assert!(archived.goal.archived_at_ms.is_some());
    assert_eq!(archived.runs.items.len(), 1);
}

#[test]
fn a_run_cannot_be_created_for_a_goal_another_person_owns() {
    let store = fixture();
    create_goal(&store, "goal-1");
    store
        .lock_connection()
        .unwrap()
        .execute(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES(?1,?2,1,1)",
            params!["user-2", "other@example.test"],
        )
        .unwrap();

    let result = store.create_run(&NewRun {
        id: "run-1",
        goal_id: "goal-1",
        user_id: "user-2",
        thread_id: "thread-1",
        parent_conversation_id: None,
        trigger: RunTrigger::Manual,
        phase: RunPhase::Planning,
        brief_snapshot: "Do not use another person's Goal",
        max_run_seconds: 60,
        report_timestamp_ms: 11,
        now_ms: 11,
    });

    assert!(result.is_err());
}

#[test]
fn manual_admission_is_idempotent_and_a_stop_cancels_the_queued_job() {
    let store = fixture();
    let goal = create_goal(&store, "goal-1");
    let run = match store
        .admit_manual_goal_run("user-1", &goal.id, "request-1", 600, 20)
        .unwrap()
    {
        GoalRunAdmission::Admitted(run) => run,
        _ => panic!("the owned Goal should admit one Run"),
    };
    let repeated = store
        .admit_manual_goal_run("user-1", &goal.id, "request-1", 600, 21)
        .unwrap();
    assert!(matches!(repeated, GoalRunAdmission::Existing(existing) if existing.id == run.id));

    let stopped = store
        .stop_goal_run("user-1", &run.id, run.version, 22)
        .unwrap();
    assert_eq!(stopped.outcome, Some(crate::goal::RunOutcome::Stopped));
    let state: String = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT state FROM run_jobs WHERE run_id=?1",
            [&run.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(state, "cancelled");
}
