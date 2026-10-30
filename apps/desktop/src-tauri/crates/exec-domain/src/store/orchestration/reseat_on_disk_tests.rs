use std::path::{Path, PathBuf};

use rusqlite::params;

use crate::exec::runs::reseat::read_reseat_prompt;
use crate::runs::RunPhase;
use crate::store::Store;

const NOW: i64 = 1_700_000_000_000;
const DURABLE_BRIEF: &str = "Continue from the immutable disk record.";
const REOPENED_DATABASE_BRIEF: &str = "This rewritten database value must not prime the parent.";

struct TemporaryDirectory(PathBuf);

impl TemporaryDirectory {
    fn create(prefix: &str) -> Self {
        let path = std::env::temp_dir().join(format!("{prefix}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}

impl Drop for TemporaryDirectory {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn seed_store(store: &Store, worktree: &Path) {
    let connection = store.lock_connection().unwrap();
    connection
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@e.com',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
             VALUES('repo-1','user-1','Exec','local','/repo','main',1,1);
             INSERT INTO loops(id,user_id,organization_id,repository_id,slug,name,created_at_ms,updated_at_ms)
             VALUES('loop-1','user-1','org-1','repo-1','durable-goal','Durable Loop',1,1);",
        )
        .unwrap();
    let worktree_path = worktree.to_string_lossy();
    connection
        .execute(
            "INSERT INTO threads(
               id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path
             ) VALUES('thread-1','repo-1','user-1','Thread',1,1,1,'main',?1)",
            [worktree_path.as_ref()],
        )
        .unwrap();
    connection
        .execute_batch(
            "INSERT INTO conversations(
               id,thread_id,user_id,title,harness_id,selected_model_id,title_source,state,created_at,updated_at
             ) VALUES('parent-1','thread-1','user-1','Parent','codex','gpt-5','generated','closed',1,1);
             INSERT INTO runs(
               id,loop_id,loop_version,user_id,organization_id,repository_id,attempt_no,trigger,thread_id,
               parent_conversation_id,phase,brief_snapshot,max_run_seconds,report_timestamp_ms,
               created_at_ms,updated_at_ms
             ) VALUES('run-1','loop-1',1,'user-1','org-1','repo-1',1,'chat','thread-1','parent-1',
               'running','Continue from the immutable disk record.',600,1,1,1);
             INSERT INTO orchestration_workers(
               id,run_id,role_id,role_name,planner,mutation_capability,title,task,state,current_generation,created_at_ms,updated_at_ms
             ) VALUES('worker-1','run-1','role','Role',0,'mutating','Worker','Do the work.','active',2,1,1);
             INSERT INTO orchestration_worker_attempts(
               worker_id,generation,candidate_position,interface_mode,harness_id,state,may_have_mutated,started_at_ms
             ) VALUES('worker-1',2,0,'managed','codex','running',1,1);
             INSERT INTO worktree_write_lease_fences(worktree_key,last_fence,updated_at_ms)
               VALUES('thread-1',7,1);
             INSERT INTO worktree_write_leases(
               worktree_key,run_id,holder_worker_id,holder_generation,fence,acquired_at_ms
             ) VALUES('thread-1','run-1','worker-1',2,7,1);",
        )
        .unwrap();
}

fn add_replacement_parent(store: &Store) {
    store
        .lock_connection()
        .unwrap()
        .execute(
            "INSERT INTO conversations(
               id,thread_id,user_id,title,harness_id,title_source,state,created_at,updated_at
             ) VALUES('replacement-1','thread-1','user-1','Replacement','codex','generated','ready',?1,?1)",
            [NOW],
        )
        .unwrap();
}

#[test]
fn reseating_after_store_reopen_preserves_live_state_and_primes_from_disk() {
    let temporary = TemporaryDirectory::create("exec-reseat-on-disk");
    let database = temporary.0.join("exec.sqlite3");
    let worktree = temporary.0.join("worktree");
    std::fs::create_dir_all(&worktree).unwrap();

    let store = Store::open(&database).unwrap();
    seed_store(&store, &worktree);
    store.materialize_run_artifacts("user-1", "run-1").unwrap();
    drop(store);

    let store = Store::open(&database).unwrap();
    let profile = store
        .reseat_profile("user-1", "run-1", "parent-1")
        .unwrap()
        .expect("a closed parent must remain re-seat eligible after reopening");
    let persisted = store.run("user-1", "run-1").unwrap().unwrap();
    assert_eq!(persisted.phase, RunPhase::Running);
    assert_eq!(
        persisted.parent_conversation_id.as_deref(),
        Some("parent-1")
    );

    // The first Store is gone. Changing the reopened database verifies the
    // continuation prompt is read from the immutable `.exec` record instead.
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE runs SET brief_snapshot=?1 WHERE id='run-1'",
            params![REOPENED_DATABASE_BRIEF],
        )
        .unwrap();
    let prompt = read_reseat_prompt(
        Path::new(&profile.worktree_path),
        profile.record_base(),
        &profile.run_id,
    )
    .unwrap();
    assert!(prompt.contains(DURABLE_BRIEF));
    assert!(!prompt.contains(REOPENED_DATABASE_BRIEF));
    assert!(prompt.contains("\"phase\": \"running\""));
    assert!(prompt.contains("\"worker-1\": \"active\""));

    add_replacement_parent(&store);
    let reseated = store
        .reseat_run_parent("user-1", "run-1", "parent-1", "replacement-1", NOW)
        .unwrap()
        .expect("the reopened Store must re-seat the preserved Run");
    assert_eq!(reseated.phase, RunPhase::Running);
    assert_eq!(
        reseated.parent_conversation_id.as_deref(),
        Some("replacement-1")
    );
    assert_eq!(reseated.reseat_count, 1);

    let connection = store.lock_connection().unwrap();
    let worker: (String, i64) = connection
        .query_row(
            "SELECT id,current_generation FROM orchestration_workers WHERE run_id='run-1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    let fence: (i64, i64) = connection
        .query_row(
            "SELECT lease.fence,fences.last_fence
             FROM worktree_write_leases AS lease
             JOIN worktree_write_lease_fences AS fences ON fences.worktree_key=lease.worktree_key
             WHERE lease.worktree_key='thread-1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(worker, ("worker-1".to_string(), 2));
    assert_eq!(fence, (7, 7));
}
