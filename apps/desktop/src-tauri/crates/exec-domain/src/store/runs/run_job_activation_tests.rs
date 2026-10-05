use super::run_jobs::RUN_JOB_LEASE_MS;
use super::*;
use crate::loops::schedule::{Schedule, ScheduleState, ALL_WEEKDAYS};
use crate::loops::LoopSlug;
use crate::store::loops::{CreateUnscheduledLoop, LoopScheduleAdmission, LoopScheduleUpdate};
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
                settings: Default::default(),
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

#[test]
fn claimed_run_binds_before_its_opening_message_then_starts() {
    let (store, claimed) = claimed_run();
    let bound = store
        .bind_claimed_run_job_parent(
            "user-1",
            &claimed.run.id,
            &claimed.worker_id,
            claimed.fence,
            "parent-1",
            NOW + 3,
        )
        .unwrap()
        .unwrap();
    assert_eq!(bound.parent_conversation_id.as_deref(), Some("parent-1"));
    assert_eq!(bound.phase, crate::runs::RunPhase::Preparing);
    let state: String = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT state FROM run_jobs WHERE run_id=?1",
            [&claimed.run.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(state, "claimed");

    let started = store
        .start_bound_run_job(
            "user-1",
            &claimed.run.id,
            &claimed.worker_id,
            claimed.fence,
            "parent-1",
            NOW + 4,
        )
        .unwrap()
        .unwrap();
    assert_eq!(started.phase, crate::runs::RunPhase::Running);
    assert_eq!(started.deadline_at_ms, Some(NOW + 4 + 600_000));
    let state: String = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT state FROM run_jobs WHERE run_id=?1",
            [&claimed.run.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(state, "succeeded");
}

#[test]
fn a_stale_claim_cannot_attach_a_parent() {
    let (store, claimed) = claimed_run();
    assert!(store
        .bind_claimed_run_job_parent(
            "user-1",
            &claimed.run.id,
            "other-engine",
            claimed.fence,
            "parent-1",
            NOW + 3,
        )
        .unwrap()
        .is_none());
    let run = store.run("user-1", &claimed.run.id).unwrap().unwrap();
    assert_eq!(run.parent_conversation_id, None);
    assert_eq!(run.phase, crate::runs::RunPhase::Preparing);
}

#[test]
fn a_parent_bound_preparing_claim_expiry_settles_instead_of_requeueing() {
    let (store, claimed) = claimed_run();
    store
        .bind_claimed_run_job_parent(
            "user-1",
            &claimed.run.id,
            &claimed.worker_id,
            claimed.fence,
            "parent-1",
            NOW + 3,
        )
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
    assert_ne!(run.phase, crate::runs::RunPhase::Running);
    let job: (String, String) = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT state,last_reason_code FROM run_jobs WHERE run_id=?1",
            [&claimed.run.id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(job.0, "dead");
    assert_eq!(job.1, "parent_bound_before_start_expired");
}
