//! A conversation's control root must survive a daemon restart.

use rusqlite::OptionalExtension;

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

/// The generation of the worker's running or admitting attempt, if any.
fn live_generation(store: &Store, worker_id: &str) -> Option<i64> {
    store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT generation FROM orchestration_worker_attempts
             WHERE worker_id=?1 AND state IN ('admitting','running')",
            [worker_id],
            |row| row.get(0),
        )
        .optional()
        .unwrap()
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
    assert_eq!(live_generation(&store, &first.worker_id), None);

    let resumed = ensure_root(&store, NOW + 2);

    assert_eq!(resumed.run_id, first.run_id);
    assert_eq!(resumed.worker_id, first.worker_id);
    assert_eq!(resumed.generation, first.generation + 1);
    assert_eq!(
        live_generation(&store, &resumed.worker_id),
        Some(resumed.generation),
        "the resumed root is live"
    );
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

    assert_eq!(again, resumed);
}

fn root_row(store: &Store, worker_id: &str) -> (String, String, String, String) {
    store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT name,path,isolation,turn_phase FROM orchestration_workers WHERE id=?1",
            [worker_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .unwrap()
}

// Every address in the tree starts at the control root, so the root must hold
// `/root` the moment it exists, in the worktree its chat already uses.
#[test]
fn the_control_root_holds_the_root_path_in_the_shared_worktree() {
    let store = store_with_conversation();

    let root = ensure_root(&store, NOW);

    assert_eq!(
        root_row(&store, &root.worker_id),
        (
            "root".into(),
            "/root".into(),
            "shared".into(),
            "running".into()
        )
    );
}

#[test]
fn control_root_is_allocated_once_under_contention() {
    let store = std::sync::Arc::new(store_with_conversation());
    let start = std::sync::Arc::new(std::sync::Barrier::new(8));
    let roots: Vec<ControlRun> = (0..8)
        .map(|_| {
            let (store, start) = (store.clone(), start.clone());
            std::thread::spawn(move || {
                start.wait();
                ensure_root(&store, NOW)
            })
        })
        .collect::<Vec<_>>()
        .into_iter()
        .map(|handle| handle.join().unwrap())
        .collect();

    assert!(
        roots.windows(2).all(|pair| pair[0] == pair[1]),
        "one identity: {roots:?}"
    );
    let rows: i64 = store
        .lock_connection()
        .unwrap()
        .query_row("SELECT COUNT(*) FROM orchestration_workers", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(rows, 1);
}

// A new generation is a new life. The one before it ended with its turn finishing and its
// gate closed, and carrying either over would leave the resumed chat unable to start agents.
#[test]
fn a_resumed_root_starts_a_fresh_life_that_can_start_agents() {
    let store = store_with_conversation();
    let first = ensure_root(&store, NOW);
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE orchestration_workers SET turn_phase='settling', idle_reason='ended'
             WHERE id=?1",
            [&first.worker_id],
        )
        .unwrap();
    assert_eq!(
        store.reconcile_orchestration_on_startup(NOW + 1).unwrap(),
        1
    );

    let resumed = ensure_root(&store, NOW + 2);

    let connection = store.lock_connection().unwrap();
    let (phase, reason): (String, Option<String>) = connection
        .query_row(
            "SELECT turn_phase,idle_reason FROM orchestration_workers WHERE id=?1",
            [&resumed.worker_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!((phase.as_str(), reason), ("running", None));
    assert_eq!(
        super::gate::ensure_open(&connection, &resumed.worker_id),
        Ok(())
    );
}

// The root worker row freezes the chat's name from the moment the run began, usually "New chat".
// The person has named the chat since (pasted text becomes a real title), so the run view must
// carry the chat's current title, or every strip and "open parent" label shows a stale one.
#[test]
fn the_control_root_is_named_by_its_chats_current_title() {
    let store = store_with_conversation();
    let root = store
        .ensure_control_run(ControlRunRequest {
            user_id: "user-1",
            thread_id: "thread-1",
            conversation_id: "conversation-1",
            objective: "New chat",
            now_ms: NOW,
        })
        .expect("control root");
    let title_of = |store: &Store| {
        store
            .thread_orchestration("user-1", "thread-1", NOW + 1)
            .expect("run view")
            .expect("active run")
            .workers
            .into_iter()
            .find(|worker| worker.id == root.worker_id)
            .expect("root row")
            .title
    };
    assert_eq!(title_of(&store), "Control");

    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET title='Research RL environments' WHERE id='conversation-1'",
            [],
        )
        .unwrap();
    assert_eq!(title_of(&store), "Research RL environments");
}
