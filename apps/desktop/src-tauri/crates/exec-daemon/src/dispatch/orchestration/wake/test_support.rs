use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use exec_domain::orchestration::wake::WAKE_COOLDOWN_MS;

use super::pump_wakes;
use crate::services::Services;

static NEXT_SCRATCH_ID: AtomicU64 = AtomicU64::new(0);

pub(super) fn services_with_active_run() -> Services {
    let unique = NEXT_SCRATCH_ID.fetch_add(1, Ordering::Relaxed);
    let root = scratch_root(unique);
    let daemon = crate::boot::boot(&root).expect("boot");
    let services = daemon.services.clone();
    services.store.lock_connection().unwrap().execute_batch(
        "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@e.com',1,1);
         INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at) VALUES('repo-1','user-1','E','local','/tmp/x','main',1,1);
         INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path) VALUES('thread-1','repo-1','user-1','T',1,1,1,'b','/tmp/x');
         INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,state,created_at,updated_at) VALUES('parent-1','thread-1','user-1','T','codex','generated','idle',1,1);
         INSERT INTO goals(id,user_id,organization_id,repository_id,slug,key,title,origin,created_at_ms,updated_at_ms) VALUES('goal-1','user-1','','repo-1','goal-1','EXE-1','T','chat',1,1);
         INSERT INTO runs(id,goal_id,user_id,organization_id,repository_id,attempt_no,trigger,thread_id,parent_conversation_id,phase,brief_snapshot,max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms) VALUES('run-1','goal-1','user-1','','repo-1',1,'chat','thread-1','parent-1','running','Do work.',3600,1,1,1);
         INSERT INTO orchestration_workers(id,run_id,role_id,role_name,planner,mutation_capability,title,task,state,current_generation,created_at_ms,updated_at_ms) VALUES('worker-a','run-1','builtin_reviewer','Reviewer',0,'read_only','T','Do work.','active',1,1,1);
         INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,interface_mode,harness_id,state,may_have_mutated,started_at_ms,ended_at_ms) VALUES('worker-a',1,0,'managed','codex','succeeded',0,1,1);",
    ).unwrap();
    let now = services.now_ms();
    services
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE orchestration_workers SET updated_at_ms = ?1 WHERE id='worker-a'",
            [now],
        )
        .unwrap();
    services
}

pub(super) fn wake_row(services: &Services) -> Option<(i64, i64, i64, Option<String>)> {
    services
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT last_wake_at_ms, pending_mail_at_last_wake, wakes_in_window, last_skip_reason
         FROM orchestration_parent_wakes WHERE run_id='run-1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .ok()
}

pub(super) fn set_attempt_running(services: &Services) {
    services
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE orchestration_worker_attempts
         SET state='running', ended_at_ms=NULL WHERE worker_id='worker-a'",
            [],
        )
        .unwrap();
    let now = services.now_ms();
    services
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE orchestration_workers SET updated_at_ms = ?1 WHERE id='worker-a'",
            [now],
        )
        .unwrap();
}

pub(super) fn paused_at(services: &Services) -> Option<i64> {
    services
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT paused_at_ms FROM orchestration_parent_wakes WHERE run_id='run-1'",
            [],
            |row| row.get(0),
        )
        .ok()
        .flatten()
}

pub(super) fn advance(services: &Services, by_ms: i64) {
    let guard = services.store.lock_connection().unwrap();
    guard
        .execute(
            "UPDATE orchestration_parent_wakes
         SET last_wake_at_ms = last_wake_at_ms - ?1 WHERE run_id='run-1'",
            [by_ms],
        )
        .unwrap();
    guard
        .execute(
            "UPDATE orchestration_mailbox SET created_at_ms = created_at_ms - ?1",
            [by_ms],
        )
        .unwrap();
}

pub(super) fn anchor(services: &Services) {
    pump_wakes(services);
    advance(services, WAKE_COOLDOWN_MS + 1);
}

fn scratch_root(unique: u64) -> PathBuf {
    let directory = std::env::temp_dir().join(format!(
        "execd-wake-{}-{}-{unique}",
        std::process::id(),
        chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default()
    ));
    std::fs::create_dir_all(&directory).unwrap();
    directory
}
