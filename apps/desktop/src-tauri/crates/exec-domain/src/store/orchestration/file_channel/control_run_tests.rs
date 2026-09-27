//! A conversation's control root must survive a daemon restart.

use super::*;
use crate::store::Store;

const NOW: i64 = 1_700_000_000_000;

fn store_with_conversation() -> Store {
    let store = Store::open_in_memory().expect("in-memory store");
    store
        .lock_connection()
        .expect("store connection")
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at)
               VALUES('user-1','person@example.com',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
               VALUES('repo-1','user-1','Exec','local','/tmp/exec-root','main',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
               VALUES('thread-1','repo-1','user-1','Control',1,1,1,'main','/tmp/exec-root');
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at)
               VALUES('conversation-1','thread-1','user-1','Control','codex','generated',1,1);",
        )
        .expect("fixture rows");
    store
}

fn ensure_root(store: &Store, now_ms: i64) -> ControlRun {
    store
        .ensure_control_run(ControlRunRequest {
            user_id: "user-1",
            thread_id: "thread-1",
            conversation_id: "conversation-1",
            objective: "Coordinate the work.",
            now_ms,
        })
        .expect("control root")
}

// Startup settles every attempt a dead daemon owned, including the root's.
// Resuming the chat afterwards must yield a root the file channel accepts,
// or every send in that chat fails until the conversation is abandoned.
#[test]
fn a_root_stopped_by_a_daemon_restart_is_resumed_as_its_next_live_generation() {
    let store = store_with_conversation();
    let first = ensure_root(&store, NOW);
    assert_eq!(
        store.reconcile_orchestration_on_startup(NOW + 1).unwrap(),
        1
    );
    assert!(store
        .live_file_channel_worker(&first.run_id, &first.worker_id)
        .unwrap()
        .is_none());

    let resumed = ensure_root(&store, NOW + 2);

    assert_eq!(resumed.run_id, first.run_id);
    assert_eq!(resumed.worker_id, first.worker_id);
    assert_eq!(resumed.generation, first.generation + 1);
    let live = store
        .live_file_channel_worker(&resumed.run_id, &resumed.worker_id)
        .unwrap()
        .expect("the resumed root is live");
    assert_eq!(live.generation, resumed.generation);
}

#[test]
fn a_live_root_keeps_its_generation_when_ensured_again() {
    let store = store_with_conversation();
    ensure_root(&store, NOW);
    assert_eq!(
        store.reconcile_orchestration_on_startup(NOW + 1).unwrap(),
        1
    );
    let resumed = ensure_root(&store, NOW + 2);

    let again = ensure_root(&store, NOW + 3);

    assert_eq!(
        again,
        ControlRun {
            tracking_key: None,
            ..resumed
        }
    );
}
