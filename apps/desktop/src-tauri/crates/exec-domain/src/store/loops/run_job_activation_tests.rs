use super::run_jobs::RUN_JOB_LEASE_MS;
use super::*;
use crate::loops::schedule::{Schedule, ScheduleState, ALL_WEEKDAYS};
use crate::loops::LoopSlug;
use crate::store::loops::{CreateUnscheduledLoop, LoopScheduleAdmission, LoopScheduleUpdate};
use crate::store::runs::RunRecord;
use crate::store::Store;

const NOW: i64 = 1_700_000_000_000;

fn claimed_run() -> (Store, ClaimedRunJob) {
    let store = Store::open_in_memory().unwrap();
    store.lock_connection().unwrap().execute_batch(
        "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','person@example.test',1,1);
         INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
           VALUES('repository-1','user-1','Exec','local','/tmp/exec','main',1,1);
         INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
           VALUES('thread-1','repository-1','user-1','Thread',1,1,1,'main','/tmp/exec-thread');
         INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at)
           VALUES('parent-1','thread-1','user-1','Scheduled','codex','generated',1,1);"
    ).unwrap();
    let slug = LoopSlug::parse("scheduled-runtime").unwrap();
    let loop_record = store
        .create_unscheduled_loop(&CreateUnscheduledLoop {
            id: "loop-1",
            user_id: "user-1",
            organization_id: "",
            repository_id: "repository-1",
            slug: &slug,
            name: "Run checks",
            goal: "Check the repository.",
            now_ms: NOW,
        })
        .unwrap();
    let schedule = Schedule {
        times: vec!["09:30".into()],
        weekdays: ALL_WEEKDAYS,
        timezone: "UTC".into(),
    };
    let configured = store
        .set_loop_schedule(
            "user-1",
            &loop_record.id,
            LoopScheduleUpdate {
                settings: crate::loops::settings::LoopSettings::codex_for_tests(),
                expected_version: loop_record.version,
                schedule: &schedule,
                state: ScheduleState::Enabled,
                time_limit_seconds: 600,
                now_ms: NOW,
            },
        )
        .unwrap();
    let LoopScheduleAdmission::Admitted(run) = store
        .admit_loop(
            "user-1",
            &loop_record.id,
            configured.next_due_at_ms.unwrap(),
            NOW + 1,
        )
        .unwrap()
    else {
        panic!("scheduled run must be admitted")
    };
    let claimed = store
        .claim_run_job("user-1", "engine-1", NOW + 2)
        .unwrap()
        .unwrap();
    assert_eq!(claimed.run.id, run.id);
    (store, claimed)
}

fn bind(
    store: &Store,
    claimed: &ClaimedRunJob,
    worker: &str,
    thread: &str,
    conversation: &str,
) -> Option<RunRecord> {
    store
        .bind_started_run_job(
            "user-1",
            &claimed.run.id,
            worker,
            claimed.fence,
            thread,
            conversation,
            NOW + 3,
        )
        .unwrap()
}

fn job_state(store: &Store, claimed: &ClaimedRunJob) -> String {
    store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT state FROM run_jobs WHERE run_id=?1",
            [&claimed.run.id],
            |row| row.get(0),
        )
        .unwrap()
}

#[test]
fn a_started_session_binds_the_run_its_work_tree_and_its_conversation_in_one_step() {
    let (store, claimed) = claimed_run();
    assert!(
        claimed.run.thread_id.is_none(),
        "a claimed Run has no work tree yet"
    );
    assert_eq!(job_state(&store, &claimed), "claimed");
    let started = bind(&store, &claimed, &claimed.worker_id, "thread-1", "parent-1").unwrap();
    assert_eq!(started.phase, crate::runs::RunPhase::Running);
    assert_eq!(started.thread_id.as_deref(), Some("thread-1"));
    assert_eq!(started.parent_conversation_id.as_deref(), Some("parent-1"));
    assert_eq!(
        started.deadline_at_ms,
        Some(NOW + 1 + 600_000),
        "the pursuit deadline, not a new budget"
    );
    assert_eq!(job_state(&store, &claimed), "succeeded");
    let marked: Option<String> = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT loop_id FROM threads WHERE id='thread-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        marked.as_deref(),
        Some("loop-1"),
        "the work tree is marked as a Loop's"
    );
}

#[test]
fn a_stale_claim_cannot_attach_a_session() {
    let (store, claimed) = claimed_run();
    assert!(bind(&store, &claimed, "other-engine", "thread-1", "parent-1").is_none());
    let run = store.run("user-1", &claimed.run.id).unwrap().unwrap();
    assert_eq!((run.parent_conversation_id, run.thread_id), (None, None));
    assert_eq!(run.phase, crate::runs::RunPhase::Preparing);
    assert_eq!(job_state(&store, &claimed), "claimed");
}

#[test]
fn a_conversation_of_another_thread_is_refused() {
    let (store, claimed) = claimed_run();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
               VALUES('thread-2','repository-1','user-1','Other',1,1,1,'x','/tmp/other');",
        )
        .unwrap();
    assert!(bind(&store, &claimed, &claimed.worker_id, "thread-2", "parent-1").is_none());
    assert_eq!(
        store.run("user-1", &claimed.run.id).unwrap().unwrap().phase,
        crate::runs::RunPhase::Preparing
    );
}

#[test]
fn a_run_that_settled_while_the_session_started_stays_settled() {
    let (store, claimed) = claimed_run();
    store
        .pause_pursuit(
            "user-1",
            &claimed.run.id,
            crate::loops::failure::PauseCode::TimeLimit,
            &Default::default(),
            None,
            NOW + 3,
        )
        .unwrap();
    assert!(bind(&store, &claimed, &claimed.worker_id, "thread-1", "parent-1").is_none());
    let run = store.run("user-1", &claimed.run.id).unwrap().unwrap();
    assert_eq!(run.phase, crate::runs::RunPhase::Settled);
    assert!(run.parent_conversation_id.is_none());
}

#[test]
fn the_start_attempt_counts_up_only_for_the_fenced_owner() {
    let (store, claimed) = claimed_run();
    let attempt = |worker: &str| {
        store
            .next_run_start_attempt("user-1", &claimed.run.id, worker, claimed.fence, NOW + 3)
            .unwrap()
    };
    assert_eq!(attempt("other-engine"), None);
    assert_eq!(attempt(&claimed.worker_id), Some(2), "claiming made it 1");
    assert_eq!(attempt(&claimed.worker_id), Some(3));
}

#[test]
fn an_expired_claim_requeues_the_run_with_a_later_start_time() {
    let (store, claimed) = claimed_run();
    assert_eq!(
        store
            .reconcile_run_jobs("user-1", NOW + 2 + RUN_JOB_LEASE_MS + 1)
            .unwrap(),
        1
    );
    let run = store.run("user-1", &claimed.run.id).unwrap().unwrap();
    assert_eq!(run.phase, crate::runs::RunPhase::Queued);
    assert_eq!(job_state(&store, &claimed), "queued");
}

#[test]
fn a_start_claimed_five_times_without_finishing_pauses_the_pursuit_with_a_notice() {
    let (store, claimed) = claimed_run();
    store
        .lock_connection()
        .unwrap()
        .execute("UPDATE run_jobs SET attempt=5", [])
        .unwrap();
    assert_eq!(
        store
            .reconcile_run_jobs("user-1", NOW + 2 + RUN_JOB_LEASE_MS + 1)
            .unwrap(),
        1
    );
    let run = store.run("user-1", &claimed.run.id).unwrap().unwrap();
    assert_eq!(run.phase, crate::runs::RunPhase::Settled);
    assert_eq!(run.outcome, Some(crate::runs::RunOutcome::Failed));
    let connection = store.lock_connection().unwrap();
    let facts: (String, String, i64) = connection
        .query_row(
            "SELECT (SELECT state FROM run_jobs),(SELECT pause_code FROM runs),(SELECT COUNT(*) FROM notifications)",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(facts, ("dead".into(), "internal_error".into(), 1));
}

#[test]
fn a_fenced_failure_pauses_with_its_cause_and_a_stale_one_changes_nothing() {
    let (store, claimed) = claimed_run();
    let facts = crate::loops::failure::PauseFacts {
        error: Some("no such agent".into()),
        ..Default::default()
    };
    let code = crate::loops::failure::PauseCode::AgentUnavailable;
    let stale = ClaimedRunJob {
        worker_id: "other-engine".into(),
        ..claimed.clone()
    };
    assert!(!store.fail_run_job(&stale, code, &facts, NOW + 3).unwrap());
    assert_eq!(job_state(&store, &claimed), "claimed");
    assert!(store.fail_run_job(&claimed, code, &facts, NOW + 3).unwrap());
    assert_eq!(job_state(&store, &claimed), "dead");
    let reason: String = store
        .lock_connection()
        .unwrap()
        .query_row("SELECT last_reason_code FROM run_jobs", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(reason, "agent_unavailable");
}
