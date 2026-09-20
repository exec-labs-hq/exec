use rusqlite::params;

use super::*;
use crate::orchestration::wake::{
    decide, ParentAvailability, WakeDecision, WakeReason, WakeSkip, MAX_AUTONOMOUS_WAKES,
};
use crate::store::Store;

const NOW: i64 = 1_700_000_000_000;

fn fixture(parent_state: &str, deleted_at: Option<i64>) -> Store {
    let store = Store::open_in_memory().unwrap();
    let connection = store.lock_connection().unwrap();
    connection
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@e.com',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
             VALUES('repo-1','user-1','Exec','local','/repo','main',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
             VALUES('thread-1','repo-1','user-1','Thread',1,1,1,'main','/repo/.worktrees/thread-1');
             INSERT INTO goals(id,user_id,organization_id,repository_id,slug,key,title,origin,created_at_ms,updated_at_ms)
             VALUES('goal-1','user-1','org-1','repo-1','durable-goal','EXE-1','Durable Goal','chat',1,1);",
        )
        .unwrap();
    connection
        .execute(
            "INSERT INTO conversations(
               id,thread_id,user_id,title,harness_id,selected_model_id,title_source,state,created_at,updated_at,deleted_at
             ) VALUES('parent-1','thread-1','user-1','Parent','codex','gpt-5','generated',?1,1,1,?2)",
            params![parent_state, deleted_at],
        )
        .unwrap();
    connection
        .execute(
            "INSERT INTO runs(
               id,goal_id,user_id,organization_id,repository_id,attempt_no,trigger,thread_id,parent_conversation_id,
               phase,brief_snapshot,max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms
             ) VALUES('run-1','goal-1','user-1','org-1','repo-1',1,'chat','thread-1','parent-1',
               'running','Do the durable work.',600,1,1,1)",
            [],
        )
        .unwrap();
    drop(connection);
    store
}

fn add_running_worker(store: &Store) {
    let connection = store.lock_connection().unwrap();
    connection
        .execute_batch(
            "INSERT INTO orchestration_workers(
               id,run_id,role_id,role_name,planner,mutation_capability,title,task,state,current_generation,created_at_ms,updated_at_ms
             ) VALUES('worker-1','run-1','role','Role',0,'mutating','Worker','Do the work.','active',2,1,1);
             INSERT INTO orchestration_worker_attempts(
               worker_id,generation,candidate_position,interface_mode,harness_id,state,may_have_mutated,started_at_ms
             ) VALUES('worker-1',2,0,'managed','codex','running',1,1);
             INSERT INTO orchestration_mailbox(
               entry_id,worker_id,generation,sequence,kind,payload_text,idempotency_key,created_at_ms
             ) VALUES('mail-1','worker-1',2,1,'progress','Still working.','mail-key',1);
             INSERT INTO run_jobs(
               run_id,state,attempt,fence,claimed_by,lease_until_ms,not_before_ms,created_at_ms,updated_at_ms
             ) VALUES('run-1','claimed',3,7,'runner-1',99,1,1,1);
             INSERT INTO orchestration_parent_wakes(
               run_id,last_wake_at_ms,pending_mail_at_last_wake,window_started_at_ms,wakes_in_window,
               stalled_workers_at_last_wake,updated_at_ms
             ) VALUES('run-1',1,1,1,4,0,1);
             INSERT INTO worktree_write_leases(
               thread_id,holder_worker_id,holder_generation,holder_kind,fence,acquired_at_ms
             ) VALUES('thread-1','worker-1',2,'managed',7,1);
             INSERT INTO worktree_write_lease_fences(thread_id,next_fence) VALUES('thread-1',8);",
        )
        .unwrap();
}

fn add_replacement_parent(store: &Store, id: &str, thread_id: &str) {
    store
        .lock_connection()
        .unwrap()
        .execute(
            "INSERT INTO conversations(
               id,thread_id,user_id,title,harness_id,title_source,state,created_at,updated_at
             ) VALUES(?1,?2,'user-1','Replacement','codex','generated','ready',?3,?3)",
            params![id, thread_id, NOW],
        )
        .unwrap();
}

fn only_candidate(store: &Store) -> WakeCandidate {
    let mut candidates = store.wake_candidates(10, NOW).unwrap();
    assert_eq!(candidates.len(), 1);
    candidates.remove(0)
}

#[test]
fn deleted_parent_with_outstanding_work_reaches_the_reseat_decision() {
    let store = fixture("idle", Some(NOW));
    add_running_worker(&store);

    let candidate = only_candidate(&store);
    assert_eq!(candidate.inputs.parent, ParentAvailability::Unavailable);
    assert!(candidate.inputs.parent_gone);
    assert_eq!(
        decide(&candidate.inputs),
        WakeDecision::Wake(WakeReason::ParentGone)
    );
}

#[test]
fn closed_parent_with_outstanding_work_reaches_the_reseat_decision() {
    let store = fixture("closed", None);
    add_running_worker(&store);

    let candidate = only_candidate(&store);
    assert_eq!(candidate.inputs.parent, ParentAvailability::Unavailable);
    assert!(candidate.inputs.parent_gone);
    assert_eq!(
        decide(&candidate.inputs),
        WakeDecision::Wake(WakeReason::ParentGone)
    );
}

#[test]
fn parent_gone_does_not_reseat_a_dormant_run_or_bypass_the_ceiling() {
    let dormant = fixture("idle", Some(NOW));
    let candidate = only_candidate(&dormant);
    assert!(candidate.inputs.parent_gone);
    assert_eq!(
        decide(&candidate.inputs),
        WakeDecision::Skip(WakeSkip::NothingOutstanding)
    );

    let bounded = fixture("closed", None);
    add_running_worker(&bounded);
    for index in 0..MAX_AUTONOMOUS_WAKES {
        bounded
            .record_parent_wake("run-1", 0, 0, NOW + index)
            .unwrap();
    }
    let candidate = only_candidate(&bounded);
    assert_eq!(
        decide(&candidate.inputs),
        WakeDecision::Skip(WakeSkip::AwaitingHuman)
    );
}

#[test]
fn null_parent_runs_are_not_reseat_candidates() {
    let store = fixture("idle", Some(NOW));
    let connection = store.lock_connection().unwrap();
    connection
        .execute_batch(
            "UPDATE runs SET phase='settled',outcome='succeeded' WHERE id='run-1';
             INSERT INTO goals(id,user_id,organization_id,repository_id,slug,key,title,origin,created_at_ms,updated_at_ms)
             VALUES('goal-2','user-1','org-1','repo-1','scheduled-goal','EXE-2','Scheduled','schedule',1,1),
                   ('goal-3','user-1','org-1','repo-1','manual-goal','EXE-3','Manual','chat',1,1);
             INSERT INTO runs(id,goal_id,user_id,organization_id,repository_id,attempt_no,trigger,thread_id,
               parent_conversation_id,phase,brief_snapshot,max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms)
             VALUES('scheduled-run','goal-2','user-1','org-1','repo-1',1,'schedule','thread-1',NULL,'running','Scheduled',600,1,1,1),
                   ('manual-run','goal-3','user-1','org-1','repo-1',1,'manual','thread-1',NULL,'running','Manual',600,1,1,1);",
        )
        .unwrap();
    drop(connection);

    assert!(store.wake_candidates(10, NOW).unwrap().is_empty());
    assert!(store
        .reseat_profile("user-1", "scheduled-run", "parent-1")
        .unwrap()
        .is_none());
}

#[test]
fn reseat_profile_is_owned_and_scoped_to_an_active_goal_run() {
    let store = fixture("idle", Some(NOW));
    let profile = store
        .reseat_profile("user-1", "run-1", "parent-1")
        .unwrap()
        .unwrap();
    assert_eq!(profile.worktree_path, "/repo/.worktrees/thread-1");
    assert_eq!(profile.goal_slug, "durable-goal");
    assert_eq!(profile.goal_title, "Durable Goal");
    assert_eq!(profile.parent_harness_id.as_deref(), Some("codex"));
    assert_eq!(profile.parent_model_id.as_deref(), Some("gpt-5"));
    assert_eq!(profile.parent_state.as_deref(), Some("idle"));
    assert!(store
        .reseat_profile("user-2", "run-1", "parent-1")
        .unwrap()
        .is_none());
    assert!(store
        .reseat_profile("user-1", "run-1", "other-parent")
        .unwrap()
        .is_none());

    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE repositories SET deleted_at=?1 WHERE id='repo-1'",
            [NOW],
        )
        .unwrap();
    assert!(store
        .reseat_profile("user-1", "run-1", "parent-1")
        .unwrap()
        .is_none());

    let settled = fixture("closed", None);
    settled
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE runs SET phase='settled',outcome='succeeded' WHERE id='run-1'",
            [],
        )
        .unwrap();
    assert!(settled
        .reseat_profile("user-1", "run-1", "parent-1")
        .unwrap()
        .is_none());
}

#[test]
fn reseat_is_atomic_preserves_runtime_state_and_is_compare_and_set() {
    let store = fixture("idle", Some(NOW));
    add_running_worker(&store);
    add_replacement_parent(&store, "replacement-1", "thread-1");

    let reseated = store
        .reseat_run_parent("user-1", "run-1", "parent-1", "replacement-1", NOW)
        .unwrap()
        .unwrap();
    assert_eq!(
        reseated.parent_conversation_id.as_deref(),
        Some("replacement-1")
    );
    assert_eq!(reseated.reseat_count, 1);
    assert_eq!(reseated.version, 2);
    assert!(store
        .reseat_run_parent("user-1", "run-1", "parent-1", "replacement-1", NOW + 1)
        .unwrap()
        .is_none());

    let connection = store.lock_connection().unwrap();
    let preserved: (i64, i64, i64, i64, i64, i64) = connection
        .query_row(
            "SELECT
               (SELECT current_generation FROM orchestration_workers WHERE id='worker-1'),
               (SELECT COUNT(*) FROM orchestration_mailbox WHERE worker_id='worker-1' AND generation=2),
               (SELECT fence FROM run_jobs WHERE run_id='run-1'),
               (SELECT fence FROM worktree_write_leases WHERE thread_id='thread-1'),
               (SELECT next_fence FROM worktree_write_lease_fences WHERE thread_id='thread-1'),
               (SELECT wakes_in_window FROM orchestration_parent_wakes WHERE run_id='run-1')",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?)),
        )
        .unwrap();
    assert_eq!(preserved, (2, 1, 7, 7, 8, 4));
    let projection_version: i64 = connection
        .query_row(
            "SELECT payload_version FROM goal_projection_outbox
             WHERE target_kind='run' AND target_id='run-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(projection_version, 2);
}

#[test]
fn reseat_rejects_wrong_thread_and_settled_runs() {
    let store = fixture("closed", None);
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
             VALUES('thread-2','repo-1','user-1','Other',1,1,1,'other','/repo/.worktrees/thread-2');",
        )
        .unwrap();
    add_replacement_parent(&store, "replacement-2", "thread-2");
    assert!(store
        .reseat_run_parent("user-1", "run-1", "parent-1", "replacement-2", NOW)
        .unwrap()
        .is_none());

    add_replacement_parent(&store, "replacement-1", "thread-1");
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE runs SET phase='settled',outcome='stopped' WHERE id='run-1'",
            [],
        )
        .unwrap();
    assert!(store
        .reseat_run_parent("user-1", "run-1", "parent-1", "replacement-1", NOW)
        .unwrap()
        .is_none());
}
