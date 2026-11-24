use super::*;
use crate::loops::LoopSlug;
use crate::runs::RunPhase;
use crate::store::runs::{NewRun, RunTrigger};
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

fn create_unscheduled_loop(store: &Store, id: &str, now_ms: i64) -> LoopRecord {
    let slug = LoopSlug::parse(&format!("loop-{id}")).unwrap();
    store
        .create_unscheduled_loop(&CreateUnscheduledLoop {
            id,
            user_id: "user-1",
            organization_id: "",
            repository_id: "repository-1",
            slug: &slug,
            name: "Improve reliability",
            goal: "Make the service resilient.",
            now_ms,
        })
        .unwrap()
}

#[test]
fn archiving_preserves_the_record() {
    let store = fixture();
    let created = create_unscheduled_loop(&store, "one", 10);
    let archived = store
        .archive_loop("user-1", "one", created.version, 12)
        .unwrap();
    assert_eq!(archived.archived_at_ms, Some(12));
    assert_eq!(archived.version, created.version + 1);
    assert_eq!(
        store
            .loop_by_id("user-1", "one")
            .unwrap()
            .unwrap()
            .archived_at_ms,
        Some(12)
    );
}

#[test]
fn run_history_uses_a_bounded_stable_keyset() {
    let store = fixture();
    let loop_record = create_unscheduled_loop(&store, "one", 10);
    for attempt in 1..=2 {
        store
            .create_run(&NewRun {
                id: &format!("run-{attempt}"),
                loop_id: &loop_record.id,
                user_id: "user-1",
                thread_id: "thread-1",
                parent_conversation_id: None,
                trigger: RunTrigger::Manual,
                phase: RunPhase::Running,
                brief_snapshot: "Improve reliability",
                max_run_seconds: 60,
                report_timestamp_ms: 10 + attempt,
                now_ms: 10 + attempt,
            })
            .unwrap();
        if attempt == 1 {
            store
                .lock_connection()
                .unwrap()
                .execute(
                    "UPDATE runs SET phase='settled',outcome='succeeded' WHERE id='run-1'",
                    [],
                )
                .unwrap();
        }
    }
    let page = store
        .loop_runs_page("user-1", &loop_record.id, None, 1)
        .unwrap();
    assert_eq!(page.items.len(), 1);
    assert_eq!(page.items[0].run.attempt_no, 2);
    let next = store
        .loop_runs_page("user-1", &loop_record.id, page.next_cursor.as_deref(), 1)
        .unwrap();
    assert_eq!(next.items[0].run.attempt_no, 1);
    let detail = store
        .loop_detail("user-1", &loop_record.id, None, 1)
        .unwrap()
        .unwrap();
    assert_eq!(detail.loop_record.id, loop_record.id);
    assert_eq!(detail.runs.items[0].run.attempt_no, 2);
}

#[test]
fn malformed_cursors_and_other_owners_are_not_accepted() {
    let store = fixture();
    let created = create_unscheduled_loop(&store, "one", 10);
    store
        .lock_connection()
        .unwrap()
        .execute(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES(?1,?2,1,1)",
            ["user-2", "other@example.test"],
        )
        .unwrap();
    assert!(store
        .loop_runs_page("user-1", &created.id, Some("v1:0:"), 1)
        .is_err());
    assert!(store.loop_by_id("user-2", &created.id).unwrap().is_none());
}
