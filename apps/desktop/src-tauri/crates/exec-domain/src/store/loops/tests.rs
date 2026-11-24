use rusqlite::params;

use super::*;
use crate::loops::LoopSlug;
use crate::runs::RunPhase;
use crate::store::runs::{LoopRunAdmission, NewRun, RunTrigger};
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

fn create_unscheduled_loop(store: &Store, id: &str) -> LoopRecord {
    let slug = LoopSlug::parse("reliability").unwrap();
    store
        .create_unscheduled_loop(&CreateUnscheduledLoop {
            id,
            user_id: "user-1",
            organization_id: "org_1",
            repository_id: "repository-1",
            slug: &slug,
            name: "Improve reliability",
            goal: "Make the service resilient.",
            now_ms: 10,
        })
        .unwrap()
}

#[test]
fn creates_a_loop() {
    let store = fixture();
    let created = create_unscheduled_loop(&store, "loop-1");

    assert_eq!(store.loop_by_id("user-1", "loop-1").unwrap(), Some(created));
}

#[test]
fn a_run_attaches_to_its_loop_and_archiving_keeps_both() {
    let store = fixture();
    create_unscheduled_loop(&store, "loop-1");
    store
        .create_run(&NewRun {
            id: "run-1",
            loop_id: "loop-1",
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
        .loop_detail("user-1", "loop-1", None, 10)
        .unwrap()
        .unwrap();
    assert_eq!(detail.runs.items[0].run.id, "run-1");
    assert_eq!(detail.runs.items[0].run.phase, RunPhase::NeedsHuman);

    let version = detail.loop_record.version;
    assert!(store
        .archive_loop("user-1", "loop-1", version, 12)
        .unwrap()
        .archived_at_ms
        .is_some());
    let archived = store
        .loop_detail("user-1", "loop-1", None, 10)
        .unwrap()
        .unwrap();
    assert!(archived.loop_record.archived_at_ms.is_some());
    assert_eq!(archived.runs.items.len(), 1);
}

#[test]
fn a_run_cannot_be_created_for_a_loop_another_person_owns() {
    let store = fixture();
    create_unscheduled_loop(&store, "loop-1");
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
        loop_id: "loop-1",
        user_id: "user-2",
        thread_id: "thread-1",
        parent_conversation_id: None,
        trigger: RunTrigger::Manual,
        phase: RunPhase::Queued,
        brief_snapshot: "Do not use another person's Loop",
        max_run_seconds: 60,
        report_timestamp_ms: 11,
        now_ms: 11,
    });

    assert!(result.is_err());
}

#[test]
fn manual_admission_is_idempotent_and_a_stop_cancels_the_queued_job() {
    let store = fixture();
    let loop_record = create_unscheduled_loop(&store, "loop-1");
    store
        .lock_connection()
        .unwrap()
        .execute("UPDATE loops SET harness_id='codex'", [])
        .unwrap();
    let run = match store
        .admit_manual_loop_run("user-1", &loop_record.id, "request-1", 20)
        .unwrap()
    {
        LoopRunAdmission::Admitted(run) => run,
        _ => panic!("the owned Loop should admit one Run"),
    };
    let repeated = store
        .admit_manual_loop_run("user-1", &loop_record.id, "request-1", 21)
        .unwrap();
    assert!(matches!(repeated, LoopRunAdmission::Existing(existing) if existing.id == run.id));

    let stopped = store
        .stop_loop_run("user-1", &run.id, run.version, 22)
        .unwrap();
    assert_eq!(stopped.outcome, Some(crate::runs::RunOutcome::Stopped));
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
