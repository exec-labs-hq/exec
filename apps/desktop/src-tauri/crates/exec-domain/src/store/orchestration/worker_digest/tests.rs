use super::*;
use crate::store::Store;

const NOW: i64 = 1_700_000_000_000;

fn fixture() -> Store {
    let store = Store::open_in_memory().unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@e.com',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at) VALUES('repo-1','user-1','E','local','/tmp/x','main',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path) VALUES('thread-1','repo-1','user-1','T',1,1,1,'b','/tmp/x');
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path) VALUES('thread-2','repo-1','user-1','T2',1,1,1,'b2','/tmp/y');
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at) VALUES('parent-1','thread-1','user-1','T','codex','generated',1,1);
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at) VALUES('parent-2','thread-2','user-1','T2','codex','generated',1,1);
             INSERT INTO goals(id,user_id,organization_id,repository_id,slug,key,title,origin,created_at_ms,updated_at_ms) VALUES('goal-1','user-1','','repo-1','goal-1','EXE-1','T','chat',1,1);
             INSERT INTO goals(id,user_id,organization_id,repository_id,slug,key,title,origin,created_at_ms,updated_at_ms) VALUES('goal-2','user-1','','repo-1','goal-2','EXE-2','T2','chat',1,1);
             INSERT INTO runs(id,goal_id,user_id,organization_id,repository_id,attempt_no,trigger,thread_id,parent_conversation_id,phase,brief_snapshot,max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms) VALUES('run-1','goal-1','user-1','','repo-1',1,'chat','thread-1','parent-1','running','Do work.',3600,1,1,1);
             INSERT INTO runs(id,goal_id,user_id,organization_id,repository_id,attempt_no,trigger,thread_id,parent_conversation_id,phase,brief_snapshot,max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms) VALUES('run-2','goal-2','user-1','','repo-1',1,'chat','thread-2','parent-2','running','Do work.',3600,1,1,1);",
        )
        .unwrap();
    store
}

/// Insert one worker with a fixed `updated_at_ms`, so ordering and cursor
/// behavior can be exercised deterministically.
fn worker(store: &Store, id: &str, run: &str, task: Option<&str>, updated_at_ms: i64) {
    let guard = store.lock_connection().unwrap();
    guard
        .execute(
            "INSERT INTO orchestration_workers(id,run_id,role_id,role_name,planner,mutation_capability,title,task,state,current_generation,exec_task_id,created_at_ms,updated_at_ms)
             VALUES(?1,?2,'builtin_reviewer','Reviewer',0,'read_only',?3,'Do work.','active',1,?4,?5,?5)",
            rusqlite::params![id, run, format!("title-{id}"), task, updated_at_ms],
        )
        .unwrap();
    guard
        .execute(
            "INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,interface_mode,harness_id,state,may_have_mutated,started_at_ms)
             VALUES(?1,1,0,'managed','codex','running',0,?2)",
            rusqlite::params![id, updated_at_ms],
        )
        .unwrap();
}

fn digests(store: &Store, since: &str) -> WorkerDigestPage {
    store
        .worker_digests_since("user-1", "thread-1", since, 50, NOW)
        .unwrap()
}

#[test]
fn an_empty_run_returns_the_cursor_it_was_given() {
    let store = fixture();
    let page = digests(&store, WORKER_DIGEST_START);
    assert!(page.workers.is_empty());
    assert_eq!(page.cursor, WORKER_DIGEST_START);
    assert!(!page.has_more);
}

#[test]
fn only_workers_changed_after_the_cursor_come_back() {
    let store = fixture();
    worker(&store, "worker-a", "run-1", None, NOW);
    worker(&store, "worker-b", "run-1", None, NOW + 10);

    let first = digests(&store, WORKER_DIGEST_START);
    assert_eq!(first.workers.len(), 2);

    // Replaying the returned cursor must yield nothing: the orchestrator has
    // already seen everything up to it.
    let second = digests(&store, &first.cursor);
    assert!(second.workers.is_empty());
    assert_eq!(second.cursor, first.cursor);

    // A later change reappears, and only that one.
    worker(&store, "worker-c", "run-1", None, NOW + 20);
    let third = digests(&store, &first.cursor);
    assert_eq!(third.workers.len(), 1);
    assert_eq!(third.workers[0].worker_id, "worker-c");
}

#[test]
fn workers_sharing_one_millisecond_are_never_skipped() {
    // The regression that motivated a keyset cursor. With a bare timestamp
    // cursor, reading `> NOW` after seeing the first of these would silently
    // drop the other two forever.
    let store = fixture();
    worker(&store, "worker-a", "run-1", None, NOW);
    worker(&store, "worker-b", "run-1", None, NOW);
    worker(&store, "worker-c", "run-1", None, NOW);

    let mut seen = Vec::new();
    let mut cursor = WORKER_DIGEST_START.to_string();
    loop {
        let page = store
            .worker_digests_since("user-1", "thread-1", &cursor, 1, NOW)
            .unwrap();
        let Some(worker) = page.workers.first() else {
            break;
        };
        seen.push(worker.worker_id.clone());
        cursor = page.cursor.clone();
        assert!(seen.len() <= 3, "paging must terminate");
    }
    assert_eq!(seen, ["worker-a", "worker-b", "worker-c"]);
}

#[test]
fn a_page_is_bounded_and_reports_more() {
    let store = fixture();
    for index in 0..5 {
        worker(
            &store,
            &format!("worker-{index}"),
            "run-1",
            None,
            NOW + index,
        );
    }
    let page = store
        .worker_digests_since("user-1", "thread-1", WORKER_DIGEST_START, 2, NOW)
        .unwrap();
    assert_eq!(page.workers.len(), 2);
    assert!(page.has_more);

    let rest = store
        .worker_digests_since("user-1", "thread-1", &page.cursor, 50, NOW)
        .unwrap();
    assert_eq!(rest.workers.len(), 3);
    assert!(!rest.has_more);
}

#[test]
fn a_caller_cannot_request_an_unbounded_page() {
    let store = fixture();
    for index in 0..3 {
        worker(
            &store,
            &format!("worker-{index}"),
            "run-1",
            None,
            NOW + index,
        );
    }
    // Far above the ceiling, and negative, both clamp into range instead of
    // letting a caller hold the connection for an arbitrary scan.
    for requested in [i64::MAX, -1, 0] {
        let page = store
            .worker_digests_since("user-1", "thread-1", WORKER_DIGEST_START, requested, NOW)
            .unwrap();
        assert!(page.workers.len() as i64 <= WORKER_DIGEST_PAGE_MAX);
    }
}

#[test]
fn another_thread_is_never_visible() {
    let store = fixture();
    worker(&store, "mine", "run-1", None, NOW);
    worker(&store, "theirs", "run-2", None, NOW);
    let page = digests(&store, WORKER_DIGEST_START);
    assert_eq!(page.workers.len(), 1);
    assert_eq!(page.workers[0].worker_id, "mine");
}

#[test]
fn the_plan_task_link_is_carried_through() {
    let store = fixture();
    worker(&store, "worker-a", "run-1", Some("01-schema"), NOW);
    let page = digests(&store, WORKER_DIGEST_START);
    assert_eq!(page.workers[0].exec_task_id.as_deref(), Some("01-schema"));
}

#[test]
fn pending_mail_counts_only_unacknowledged_current_generation_entries() {
    let store = fixture();
    worker(&store, "worker-a", "run-1", None, NOW);
    store
        .mailbox_append("worker-a", 1, "report", "All done.", "key-1", NOW)
        .unwrap();
    store
        .mailbox_append("worker-a", 1, "question", "Which one?", "key-2", NOW)
        .unwrap();

    let page = digests(&store, WORKER_DIGEST_START);
    assert_eq!(page.workers[0].pending_mail, 2);

    // Acknowledging drops the count, which is what lets an orchestrator use
    // this field to decide who is worth a full status read.
    let entries = store.mailbox_list("worker-a", Some(1), true).unwrap();
    store
        .mailbox_acknowledge_entry("worker-a", 1, &entries[0].entry_id, NOW + 1)
        .unwrap();
    let page = digests(&store, WORKER_DIGEST_START);
    assert_eq!(page.workers[0].pending_mail, 1);
}

#[test]
fn a_queued_request_appears_with_its_wait_time() {
    let store = fixture();
    store
        .queue_enqueue(&super::super::queue::QueueEnqueue {
            user_id: "user-1",
            thread_id: "thread-1",
            parent_conversation_id: "parent-1",
            role_id: "builtin_reviewer",
            task: "Inspect.",
            title: "Inspect",
            requested_agent_id: None,
            idempotency_key: None,
            exec_task_id: Some("02-auth"),
            delegation_receipt_id: None,
            parent_worker_id: None,
            tree_role: None,
            now_ms: NOW,
        })
        .unwrap();

    let a_week = 7 * 24 * 60 * 60 * 1000;
    let page = store
        .worker_digests_since("user-1", "thread-1", WORKER_DIGEST_START, 50, NOW + a_week)
        .unwrap();
    assert_eq!(page.workers.len(), 1);
    let queued = &page.workers[0];
    assert_eq!(queued.liveness, WorkerLiveness::Queued);
    assert_eq!(queued.exec_task_id.as_deref(), Some("02-auth"));
    assert_eq!(queued.queued_for_ms, Some(a_week));
    // A week-old request is still listed as waiting work, not as a failure.
    assert_eq!(queued.pending_mail, 0);
}

#[test]
fn a_corrupt_cursor_rereads_from_the_start_instead_of_failing() {
    let store = fixture();
    worker(&store, "worker-a", "run-1", None, NOW);
    for bad in ["", "not-a-cursor", "abc:def", ":::"] {
        let page = store
            .worker_digests_since("user-1", "thread-1", bad, 50, NOW)
            .unwrap();
        assert_eq!(page.workers.len(), 1, "cursor {bad:?} should not error");
    }
}
