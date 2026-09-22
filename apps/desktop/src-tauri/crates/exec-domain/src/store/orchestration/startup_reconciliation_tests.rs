use crate::orchestration::wake::{
    decide, ParentAvailability, WakeDecision, WakeReason, WAKE_COOLDOWN_MS,
};
use crate::store::Store;

const NOW: i64 = 1_700_000_000_000;

fn fixture() -> Store {
    let store = Store::open_in_memory().unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@e.com',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
               VALUES('repo-1','user-1','Exec','local','/tmp/exec','main',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
               VALUES('thread-1','repo-1','user-1','Thread',1,1,1,'main','/tmp/exec');
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,state,created_at,updated_at)
               VALUES('parent-1','thread-1','user-1','Parent','codex','generated','working',1,1);
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,state,created_at,updated_at)
               VALUES('chat-1','thread-1','user-1','Plain chat','codex','generated','working',1,1);
             INSERT INTO goals(id,user_id,organization_id,repository_id,slug,key,title,origin,created_at_ms,updated_at_ms)
               VALUES('goal-1','user-1','','repo-1','goal-1','EXE-1','Goal','chat',1,1);
             INSERT INTO runs(id,goal_id,user_id,organization_id,repository_id,attempt_no,trigger,thread_id,parent_conversation_id,phase,brief_snapshot,max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms)
               VALUES('run-1','goal-1','user-1','','repo-1',1,'chat','thread-1','parent-1','running','Do work.',3600,1,1,1);
             INSERT INTO orchestration_workers(id,run_id,role_id,role_name,planner,mutation_capability,title,task,state,current_generation,created_at_ms,updated_at_ms)
               VALUES('worker-1','run-1','builtin_reviewer','Reviewer',0,'read_only','Review','Do work.','active',1,1,1);
             INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,interface_mode,harness_id,state,may_have_mutated,started_at_ms)
               VALUES('worker-1',1,0,'managed','codex','running',0,1);",
        )
        .unwrap();
    store
}

fn conversation_state(store: &Store, conversation_id: &str) -> String {
    store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT state FROM conversations WHERE id=?1",
            [conversation_id],
            |row| row.get(0),
        )
        .unwrap()
}

#[test]
fn startup_recovery_makes_crash_remnant_parents_wakeable() {
    let store = fixture();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE orchestration_workers SET status_state='working' WHERE id='worker-1'",
            [],
        )
        .unwrap();

    assert_eq!(store.reconcile_orchestration_on_startup(NOW).unwrap(), 1);
    assert_eq!(conversation_state(&store, "parent-1"), "idle");
    assert_eq!(conversation_state(&store, "chat-1"), "idle");
    let status: String = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT status_state FROM orchestration_workers WHERE id='worker-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(status, "stopped");

    // The first scheduler pass anchors the recovered run. Once its normal
    // pacing window elapses, the restart receipt wakes the resumed parent.
    store.anchor_parent_wake("run-1", NOW + 1).unwrap();
    let candidate = store
        .wake_candidates(1, NOW + WAKE_COOLDOWN_MS + 2)
        .unwrap()
        .pop()
        .expect("recovered run is a wake candidate");
    assert_eq!(candidate.inputs.parent, ParentAvailability::Ready);
    assert_eq!(
        decide(&candidate.inputs),
        WakeDecision::Wake(WakeReason::Milestone)
    );
}

#[test]
fn startup_recovery_repairs_a_failed_parent_when_its_worker_was_interrupted() {
    let store = fixture();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET state='failed' WHERE id='parent-1'",
            [],
        )
        .unwrap();

    store.reconcile_orchestration_on_startup(NOW).unwrap();

    assert_eq!(
        conversation_state(&store, "parent-1"),
        "idle",
        "a parent stranded by the prior missing-session path must reach the normal recovery path"
    );
}

#[test]
fn startup_recovery_keeps_unrelated_failed_conversations_failed() {
    let store = fixture();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "UPDATE conversations SET state='failed' WHERE id IN ('parent-1','chat-1');
             UPDATE orchestration_worker_attempts
             SET state='stopped', failure_code='agent_error', ended_at_ms=1
             WHERE worker_id='worker-1' AND generation=1;",
        )
        .unwrap();

    store.reconcile_orchestration_on_startup(NOW).unwrap();

    assert_eq!(conversation_state(&store, "parent-1"), "failed");
    assert_eq!(conversation_state(&store, "chat-1"), "failed");
}

#[test]
fn startup_recovery_is_atomic_when_conversation_reset_fails() {
    let store = fixture();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "CREATE TRIGGER reject_startup_idle
             BEFORE UPDATE OF state ON conversations
             WHEN NEW.state='idle'
             BEGIN
               SELECT RAISE(ABORT, 'conversation reset fault');
             END;",
        )
        .unwrap();

    assert!(store.reconcile_orchestration_on_startup(NOW).is_err());
    let state: String = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT state FROM orchestration_worker_attempts WHERE worker_id='worker-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(state, "running", "worker settlement must roll back too");
}
