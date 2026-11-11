//! The digest reads on its own connection and says how long a working task has been quiet.
//!
//! Each test names the wrong answer it prevents: a status question stalling behind a long write, a
//! stuck task described as busy, or a recent-chats read that gets slower as history grows.

use super::voice_digest::CANDIDATE_SQL;
use super::voice_digest_tests::{ask, chat, query, step, NOW};
use super::*;
use std::sync::mpsc;
use std::time::Duration;

fn file_store(directory: &tempfile::TempDir) -> Store {
    let store = Store::open(&directory.path().join("ledger.sqlite")).unwrap();
    store
        .upsert_user(&crate::store::test_support::user())
        .unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO repositories(id,user_id,name,origin,created_at,updated_at,path,base_branch)
               VALUES('repository-1','user-1','exec','local',1,1,'/tmp/exec','main');
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
               VALUES('thread-1','repository-1','user-1','Thread',1,1,1,'thread-1','/tmp/thread-1');",
        )
        .unwrap();
    chat(
        &store,
        "chat-1",
        "thread-1",
        "Render preview",
        "claude_code",
    );
    ask(&store, "chat-1", "turn-1", "write an artifact", 9_000);
    store
}

// Wrong outcome: the digest took the one lock every ledger write holds, so a status question waited
// behind a large write and the person heard silence. A reader of the file never needs that lock.
#[test]
fn a_status_read_finishes_while_a_write_is_in_progress() {
    let directory = tempfile::tempdir().unwrap();
    let store = std::sync::Arc::new(file_store(&directory));
    let writer = store.lock_connection().unwrap();
    writer
        .execute_batch("BEGIN IMMEDIATE; UPDATE conversations SET title = 'half written';")
        .unwrap();

    let (sender, receiver) = mpsc::channel();
    let reader = {
        let store = store.clone();
        std::thread::spawn(move || {
            let running = ["chat-1".to_string()];
            let mut ask = query(None);
            ask.running_conversations = &running;
            let _ = sender.send(store.recent_task_digests(ask));
        })
    };
    let page = receiver
        .recv_timeout(Duration::from_secs(2))
        .expect("the status read must not wait for the writer");
    writer.execute_batch("ROLLBACK;").unwrap();
    drop(writer);
    reader.join().unwrap();

    let task = &page.unwrap().tasks[0];
    assert_ne!(
        task.title, "half written",
        "an uncommitted write is never reported"
    );
}

// Wrong outcome: "working" for a task whose agent went silent an hour ago. Says how long it has been quiet.
#[test]
fn a_working_task_says_how_long_the_agent_has_been_quiet() {
    let directory = tempfile::tempdir().unwrap();
    let store = file_store(&directory);
    step(&store, "s1", "chat-1", "turn-1", "bash");
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversation_items SET created_at = ?1 WHERE id = 's1'",
            [NOW - 600],
        )
        .unwrap();
    let running = ["chat-1".to_string()];
    let mut ask = query(None);
    ask.running_conversations = &running;

    let task = &store.recent_task_digests(ask).unwrap().tasks[0];

    assert_eq!(task.state, DigestState::Working);
    assert_eq!(task.quiet_for.as_deref(), Some("10 minutes"));
}

// Wrong outcome: a finished task described as "quiet", which reads as "stuck".
#[test]
fn a_finished_task_has_no_quiet_time() {
    let directory = tempfile::tempdir().unwrap();
    let store = file_store(&directory);
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversation_turns SET terminal_state = 'completed', completed_at = 9100",
            [],
        )
        .unwrap();

    let task = &store.recent_task_digests(query(None)).unwrap().tasks[0];

    assert_eq!(task.state, DigestState::Done);
    assert_eq!(task.quiet_for, None);
}

// Wrong outcome: a recent-chats read that scans and sorts every chat the person ever had.
#[test]
fn the_recent_chats_read_walks_the_recency_index_without_sorting() {
    let directory = tempfile::tempdir().unwrap();
    let store = file_store(&directory);
    let connection = store.lock_connection().unwrap();
    let plan: String = connection
        .prepare(&format!("EXPLAIN QUERY PLAN {CANDIDATE_SQL}"))
        .unwrap()
        .query_map(params!["user-1", 40], |row| row.get::<_, String>(3))
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap()
        .join(" | ");
    assert!(plan.contains("conversations_user_recent_idx"), "{plan}");
    assert!(!plan.contains("TEMP B-TREE"), "{plan}");
}
