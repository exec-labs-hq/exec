use std::collections::VecDeque;
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use exec_domain::exec::runs::report;
use exec_domain::loops::schedule::{Schedule, ScheduleState, ALL_WEEKDAYS};
use exec_domain::loops::LoopSlug;
use exec_domain::store::loops::{CreateUnscheduledLoop, LoopScheduleAdmission, LoopScheduleUpdate};
use exec_domain::store::Store;

use super::super::reports::write_terminal_run_reports;
use super::{seat_claimed_run, ParentCandidate, ParentSessionHost};

const NOW: i64 = 1_700_000_000_000;

struct FakeParentHost {
    store: Arc<Store>,
    attempts: Mutex<VecDeque<Result<String, String>>>,
    candidates: Vec<ParentCandidate>,
    sent: Mutex<Vec<(String, String)>>,
    closed: Mutex<Vec<String>>,
    send_fails: bool,
    close_fails: bool,
}

impl ParentSessionHost for FakeParentHost {
    fn candidates(&self, _: &str) -> Result<Vec<ParentCandidate>, String> {
        Ok(self.candidates.clone())
    }

    fn create_parent(
        &self,
        user_id: &str,
        thread_id: &str,
        title: &str,
        candidate: &ParentCandidate,
    ) -> Result<String, String> {
        let id = self.attempts.lock().unwrap().pop_front().unwrap();
        let id = id?;
        self.store
            .lock_connection()
            .unwrap()
            .execute(
                "INSERT INTO conversations(
               id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at
             ) VALUES(?1,?2,?3,?4,?5,'generated',?6,?6)",
                (
                    &id,
                    &thread_id,
                    &user_id,
                    &title,
                    &candidate.harness_id,
                    NOW,
                ),
            )
            .unwrap();
        Ok(id)
    }

    fn send_objective(
        &self,
        _: &str,
        conversation_id: &str,
        objective: &str,
    ) -> Result<(), String> {
        self.sent
            .lock()
            .unwrap()
            .push((conversation_id.into(), objective.into()));
        (!self.send_fails)
            .then_some(())
            .ok_or_else(|| "send_failed".to_string())
    }

    fn close_parent(&self, _: &str, conversation_id: &str) -> Result<(), String> {
        self.closed
            .lock()
            .unwrap()
            .push(conversation_id.to_string());
        (!self.close_fails)
            .then_some(())
            .ok_or_else(|| "close_failed".to_string())
    }
}

fn scratch_root() -> PathBuf {
    let root = std::env::temp_dir().join(format!("execd-scheduled-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&root).unwrap();
    root
}

fn claimed_run() -> (Arc<Store>, exec_domain::store::runs::ClaimedRunJob, PathBuf) {
    let store = Arc::new(Store::open_in_memory().unwrap());
    let worktree = scratch_root();
    store.lock_connection().unwrap().execute_batch(&format!(
        "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','person@example.test',1,1);
         INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
           VALUES('repository-1','user-1','Exec','local','{}','main',1,1);
         INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
           VALUES('thread-1','repository-1','user-1','Thread',1,1,1,'main','{}');",
        worktree.display(), worktree.display(),
    )).unwrap();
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
        panic!("scheduled Loop must admit")
    };
    let claimed = store
        .claim_run_job("user-1", "test-engine", NOW + 2)
        .unwrap()
        .unwrap();
    assert_eq!(claimed.run.id, run.id);
    (store, claimed, worktree)
}

fn candidate(id: &str) -> ParentCandidate {
    ParentCandidate {
        harness_id: id.into(),
    }
}

#[test]
fn scheduled_run_falls_through_then_seats_and_opens_a_delegating_parent() {
    let (store, claimed, worktree) = claimed_run();
    let host = FakeParentHost {
        store: store.clone(),
        attempts: Mutex::new(VecDeque::from([
            Err("first_unavailable".into()),
            Ok("parent-1".into()),
        ])),
        candidates: vec![candidate("codex"), candidate("pi")],
        sent: Mutex::new(Vec::new()),
        closed: Mutex::new(Vec::new()),
        send_fails: false,
        close_fails: false,
    };

    seat_claimed_run(&host, store.clone(), claimed.clone(), NOW + 3).unwrap();

    let run = store.run("user-1", &claimed.run.id).unwrap().unwrap();
    assert_eq!(run.parent_conversation_id.as_deref(), Some("parent-1"));
    assert_eq!(run.phase, exec_domain::runs::RunPhase::Running);
    assert_eq!(
        *host.sent.lock().unwrap(),
        vec![("parent-1".into(), "Check the repository.".into())]
    );
    assert!(worktree.join(".exec/loops/scheduled-runtime/runs").is_dir());
    let _ = fs::remove_dir_all(worktree);
}

#[test]
fn failed_opening_delivery_settles_instead_of_leaving_a_parentless_run() {
    let (store, claimed, worktree) = claimed_run();
    let host = FakeParentHost {
        store: store.clone(),
        attempts: Mutex::new(VecDeque::from([Ok("parent-1".into())])),
        candidates: vec![candidate("codex")],
        sent: Mutex::new(Vec::new()),
        closed: Mutex::new(Vec::new()),
        send_fails: true,
        close_fails: false,
    };

    seat_claimed_run(&host, store.clone(), claimed.clone(), NOW + 3).unwrap();

    let run = store.run("user-1", &claimed.run.id).unwrap().unwrap();
    assert_eq!(run.phase, exec_domain::runs::RunPhase::Settled);
    assert_eq!(run.outcome, Some(exec_domain::runs::RunOutcome::Failed));
    assert_eq!(*host.closed.lock().unwrap(), vec!["parent-1"]);
    assert_eq!(write_terminal_run_reports(&store, NOW + 4), 1);
    assert!(report::read(
        &worktree,
        &report::relative_path("scheduled-runtime", &claimed.run.id),
    )
    .unwrap()
    .contains("Status: failed"));
    let _ = fs::remove_dir_all(worktree);
}

#[test]
fn opening_delivery_failure_settles_even_when_parent_cleanup_reports_an_error() {
    let (store, claimed, worktree) = claimed_run();
    let host = FakeParentHost {
        store: store.clone(),
        attempts: Mutex::new(VecDeque::from([Ok("parent-1".into())])),
        candidates: vec![candidate("codex")],
        sent: Mutex::new(Vec::new()),
        closed: Mutex::new(Vec::new()),
        send_fails: true,
        close_fails: true,
    };

    let error = seat_claimed_run(&host, store.clone(), claimed.clone(), NOW + 3).unwrap_err();

    assert_eq!(error, "close_failed");
    let run = store.run("user-1", &claimed.run.id).unwrap().unwrap();
    assert_eq!(run.phase, exec_domain::runs::RunPhase::Settled);
    assert_eq!(*host.closed.lock().unwrap(), vec!["parent-1"]);
    let _ = fs::remove_dir_all(worktree);
}

#[test]
fn a_lost_claim_closes_the_unbound_parent_without_changing_the_run() {
    let (store, claimed, worktree) = claimed_run();
    store
        .fail_run_job(
            "user-1",
            &claimed.run.id,
            &claimed.worker_id,
            claimed.fence,
            "superseded",
            NOW + 3,
        )
        .unwrap();
    let host = FakeParentHost {
        store: store.clone(),
        attempts: Mutex::new(VecDeque::from([Ok("parent-1".into())])),
        candidates: vec![candidate("codex")],
        sent: Mutex::new(Vec::new()),
        closed: Mutex::new(Vec::new()),
        send_fails: false,
        close_fails: false,
    };

    seat_claimed_run(&host, store.clone(), claimed.clone(), NOW + 4).unwrap();

    let run = store.run("user-1", &claimed.run.id).unwrap().unwrap();
    assert_eq!(run.phase, exec_domain::runs::RunPhase::Settled);
    assert_eq!(run.parent_conversation_id, None);
    assert_eq!(*host.closed.lock().unwrap(), vec!["parent-1"]);
    assert!(host.sent.lock().unwrap().is_empty());
    let _ = fs::remove_dir_all(worktree);
}
