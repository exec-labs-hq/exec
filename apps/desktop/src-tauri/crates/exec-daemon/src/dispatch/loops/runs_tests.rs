use std::fs;
use std::ops::Deref;
use std::path::PathBuf;

use exec_domain::loops::LoopSlug;
use exec_domain::store::loops::CreateUnscheduledLoop;
use exec_domain::store::runs::{LoopRunAdmission, LoopRunSkipReason};
use exec_domain::VerifiedPrincipal;
use tempfile::{Builder, TempDir};

use super::{start, RunStartArgs, RunStartOutcome};
use crate::dispatch::RequestContext;

struct SeededDaemon {
    daemon: crate::boot::Daemon,
    // Drop after the daemon releases its database and runtime.
    _root: TempDir,
}

impl Deref for SeededDaemon {
    type Target = crate::boot::Daemon;

    fn deref(&self) -> &Self::Target {
        &self.daemon
    }
}

fn seeded_daemon() -> (SeededDaemon, PathBuf) {
    let root = Builder::new()
        .prefix(&format!("execd-run-start-{}-", std::process::id()))
        .tempdir()
        .expect("temporary run root");
    let worktree = root.path().join("worktree");
    let worktree_path = worktree.to_string_lossy().into_owned();
    fs::create_dir_all(&worktree).unwrap();
    let daemon = crate::boot::boot_test_fixture(root.path()).unwrap();
    daemon
        .services
        .store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at)
               VALUES('user-1','person@example.test',1,1);
             INSERT INTO repositories(
               id,user_id,name,origin,path,base_branch,created_at,updated_at
             ) VALUES('repository-1','user-1','Exec','local','/tmp/exec','main',1,1);
             INSERT INTO threads(
               id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path
             ) VALUES('thread-1','repository-1','user-1','Thread',1,1,1,'main','/tmp/exec-thread');",
        )
        .unwrap();
    daemon
        .services
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE threads SET worktree_path=?1 WHERE id='thread-1'",
            [&worktree_path],
        )
        .unwrap();
    let slug = LoopSlug::parse("reduce-failures").unwrap();
    daemon
        .services
        .store
        .create_unscheduled_loop(&CreateUnscheduledLoop {
            id: "loop-1",
            user_id: "user-1",
            organization_id: "",
            repository_id: "repository-1",
            slug: &slug,
            name: "Reduce failures",
            goal: "Make the suite reliable.",
            now_ms: 1,
        })
        .unwrap();
    (
        SeededDaemon {
            daemon,
            _root: root,
        },
        worktree,
    )
}

fn context() -> RequestContext {
    RequestContext {
        principal: VerifiedPrincipal {
            user_id: "user-1".to_string(),
            organization_id: None,
            organization_role: None,
        },
        subscriber_id: "test-subscriber".to_string(),
        delegated_actor: None,
        control: None,
    }
}

#[test]
fn start_request_is_strict_and_never_accepts_a_lane() {
    assert!(serde_json::from_value::<RunStartArgs>(serde_json::json!({
        "loop_id": "loop-1", "request_id": "request-1"
    }))
    .is_ok());
    assert!(serde_json::from_value::<RunStartArgs>(serde_json::json!({
        "loop_id": "loop-1", "request_id": "request-1", "lane": "running"
    }))
    .is_err());
}

#[test]
fn a_resume_carries_the_paused_pursuit_and_the_answer() {
    let args: RunStartArgs = serde_json::from_value(serde_json::json!({
        "loop_id": "loop-1", "request_id": "request-1",
        "resume_pursuit_id": "pursuit-1", "message": "Use the first registry."
    }))
    .unwrap();
    assert_eq!(args.resume_pursuit_id.as_deref(), Some("pursuit-1"));
    assert_eq!(args.message.as_deref(), Some("Use the first registry."));
}

#[test]
fn an_answer_with_nothing_to_resume_is_refused_before_anything_is_admitted() {
    let (daemon, _worktree) = seeded_daemon();
    let error = start(
        &daemon.services,
        &context(),
        RunStartArgs {
            loop_id: "loop-1".to_string(),
            request_id: "request-1".to_string(),
            resume_pursuit_id: None,
            message: Some("hello".to_string()),
        },
    )
    .unwrap_err();
    assert_eq!(error.code, "invalid_request");
    let runs: i64 = daemon
        .services
        .store
        .lock_connection()
        .unwrap()
        .query_row("SELECT COUNT(*) FROM runs", [], |row| row.get(0))
        .unwrap();
    assert_eq!(runs, 0);
}

#[test]
fn resuming_a_pursuit_that_is_not_paused_is_a_finite_refusal_not_an_error() {
    let (daemon, _worktree) = seeded_daemon();
    daemon
        .services
        .store
        .lock_connection()
        .unwrap()
        .execute("UPDATE loops SET harness_id='codex'", [])
        .unwrap();
    let result = start(
        &daemon.services,
        &context(),
        RunStartArgs {
            loop_id: "loop-1".to_string(),
            request_id: "request-2".to_string(),
            resume_pursuit_id: Some("no-such-pursuit".to_string()),
            message: None,
        },
    )
    .unwrap();
    assert_eq!(
        (result["admitted"].as_bool(), result["reasonCode"].as_str()),
        (Some(false), Some("not_paused"))
    );
}

#[test]
fn another_persons_loop_cannot_be_resumed() {
    let (daemon, _worktree) = seeded_daemon();
    let mut other = context();
    other.principal.user_id = "user-2".into();
    let error = start(
        &daemon.services,
        &other,
        RunStartArgs {
            loop_id: "loop-1".to_string(),
            request_id: "request-3".to_string(),
            resume_pursuit_id: Some("p".to_string()),
            message: None,
        },
    )
    .unwrap_err();
    assert_eq!(error.code, "loop_unavailable");
}

#[test]
fn every_refusal_is_a_finite_start_outcome() {
    for (reason, code) in [
        (LoopRunSkipReason::AgentNotChosen, "agent_not_chosen"),
        (LoopRunSkipReason::NotPaused, "not_paused"),
        (LoopRunSkipReason::WorkspaceRemoved, "workspace_removed"),
        (
            LoopRunSkipReason::TooCloseToNextTime,
            "too_close_to_next_time",
        ),
        (LoopRunSkipReason::RunStillActive, "already_running"),
    ] {
        let outcome = RunStartOutcome::from(LoopRunAdmission::Skipped(reason));
        assert_eq!(outcome.run_id, None);
        assert!(!outcome.admitted);
        assert_eq!(outcome.reason_code, Some(code));
    }
}

#[test]
fn start_admits_the_owned_loop_as_a_queued_pursuit_with_no_work_tree_yet() {
    let (daemon, worktree) = seeded_daemon();
    daemon
        .services
        .store
        .lock_connection()
        .unwrap()
        .execute("UPDATE loops SET harness_id='codex'", [])
        .unwrap();
    let result = start(
        &daemon.services,
        &context(),
        RunStartArgs {
            loop_id: "loop-1".to_string(),
            request_id: "request-1".to_string(),
            resume_pursuit_id: None,
            message: None,
        },
    )
    .unwrap();
    let run_id = result["runId"].as_str().unwrap();

    assert_eq!(result["admitted"], true);
    let run = daemon
        .services
        .store
        .run("user-1", run_id)
        .unwrap()
        .unwrap();
    assert_eq!(run.repository_id, "repository-1");
    assert_eq!(
        run.thread_id, None,
        "the session start makes the work tree, later"
    );
    assert_eq!(run.parent_conversation_id, None);
    assert_eq!(
        run.max_run_seconds, 7_200,
        "a Loop with no limit gets the default"
    );
    assert!(
        !worktree.join(".exec/loops").exists(),
        "no record is written until a work tree exists"
    );
    // The contract under test is that starting a Loop ENQUEUES a run job
    // for the run. That is proven by the row existing. The job state
    // machine itself is covered deterministically, without a live pump, in
    // exec-domain store::loops::run_job_activation_tests.
    let job_count: i64 = daemon
        .services
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM run_jobs WHERE run_id=?1",
            [&run.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        job_count, 1,
        "starting a Loop must enqueue exactly one run job"
    );

    let repeated = start(
        &daemon.services,
        &context(),
        RunStartArgs {
            loop_id: "loop-1".to_string(),
            request_id: "request-1".to_string(),
            resume_pursuit_id: None,
            message: None,
        },
    )
    .unwrap();
    assert_eq!(repeated["runId"], run.id);
    assert!(!repeated["admitted"].as_bool().unwrap());
}

#[test]
fn the_run_page_is_read_for_the_owner_and_refused_to_everyone_else() {
    let (daemon, _worktree) = seeded_daemon();
    daemon
        .services
        .store
        .lock_connection()
        .unwrap()
        .execute("UPDATE loops SET harness_id='codex'", [])
        .unwrap();
    let started = start(
        &daemon.services,
        &context(),
        RunStartArgs {
            loop_id: "loop-1".to_string(),
            request_id: "request-1".to_string(),
            resume_pursuit_id: None,
            message: None,
        },
    )
    .unwrap();
    let run_id = started["runId"].as_str().unwrap();
    let page = crate::dispatch::loops::dispatch(
        &daemon.services,
        &context(),
        "loop_run_get",
        serde_json::json!({ "loop_id": "loop-1", "run_id": run_id }),
    )
    .unwrap();
    assert_eq!(page["run"]["number"], 1);
    assert_eq!(page["run"]["phase"], "queued");
    assert_eq!(page["loop"]["name"], "Reduce failures");
    assert_eq!(page["resume"]["refusal"], "loop_working");
    let mut stranger = context();
    stranger.principal.user_id = "user-2".into();
    let refused = crate::dispatch::loops::dispatch(
        &daemon.services,
        &stranger,
        "loop_run_get",
        serde_json::json!({ "loop_id": "loop-1", "run_id": run_id }),
    )
    .unwrap_err();
    assert_eq!(refused.code, "run_unavailable");
}

#[test]
fn fixture_removes_temporary_root_after_return_and_panic() {
    let (daemon, worktree) = seeded_daemon();
    let root = daemon.services.private_roots.root.clone();
    let worktree_root = worktree.parent().expect("worktree parent").to_path_buf();
    assert!(root.exists());
    drop(daemon);
    drop(worktree);
    assert!(!root.exists(), "daemon root remains after normal return");
    assert!(
        !worktree_root.exists(),
        "worktree root remains after normal return"
    );

    let mut panic_roots = None;
    let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let (daemon, worktree) = seeded_daemon();
        panic_roots = Some((
            daemon.services.private_roots.root.clone(),
            worktree.parent().expect("worktree parent").to_path_buf(),
        ));
        panic!("intentional fixture failure");
    }));
    assert!(outcome.is_err());
    let (daemon_root, worktree_root) = panic_roots.expect("panic fixture roots");
    assert!(!daemon_root.exists(), "daemon root remains after panic");
    assert!(!worktree_root.exists(), "worktree root remains after panic");
}
