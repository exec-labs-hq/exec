//! Person-initiated Goal Run admission.

use exec_domain::reliability::ServiceError;
use exec_domain::store::goals::{GoalRunAdmission, GoalRunSkipReason};
use serde::{Deserialize, Serialize};

use super::support::{goal_unavailable, invalid_request, storage_error};
use crate::dispatch::support::{decode, to_json};
use crate::dispatch::RequestContext;
use crate::services::Services;

const DEFAULT_MAX_RUN_SECONDS: i64 = 3_600;

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    start(services, context, decode(payload)?)
}

fn start(
    services: &Services,
    context: &RequestContext,
    args: RunStartArgs,
) -> Result<serde_json::Value, ServiceError> {
    let max_run_seconds = services
        .store
        .goal_run_max_seconds(&context.principal.user_id, &args.goal_id)
        .map_err(storage_error)?
        .unwrap_or(DEFAULT_MAX_RUN_SECONDS);
    let outcome = services
        .store
        .admit_manual_goal_run(
            &context.principal.user_id,
            &args.goal_id,
            &args.request_id,
            max_run_seconds,
            services.now_ms(),
        )
        .map_err(admission_error)?;
    materialize_admitted_run(services, context, &outcome)?;
    services.loop_runtime.wake();
    to_json(&RunStartOutcome::from(outcome))
}

fn materialize_admitted_run(
    services: &Services,
    context: &RequestContext,
    outcome: &GoalRunAdmission,
) -> Result<(), ServiceError> {
    let run_id = match outcome {
        GoalRunAdmission::Admitted(run) | GoalRunAdmission::Existing(run) => Some(&run.id),
        GoalRunAdmission::Skipped(_) => None,
    };
    if let Some(run_id) = run_id {
        services
            .store
            .materialize_run_artifacts(&context.principal.user_id, run_id)
            .map_err(storage_error)?;
    }
    Ok(())
}

fn admission_error(error: String) -> ServiceError {
    match error.as_str() {
        "Goal is unavailable." => goal_unavailable(),
        "Run input is not valid." => invalid_request("That Run request is not valid."),
        _ => storage_error(error),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct RunStartArgs {
    goal_id: String,
    request_id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RunStartOutcome {
    run_id: Option<String>,
    admitted: bool,
    reason_code: Option<&'static str>,
}

impl From<GoalRunAdmission> for RunStartOutcome {
    fn from(outcome: GoalRunAdmission) -> Self {
        match outcome {
            GoalRunAdmission::Admitted(run) => Self {
                run_id: Some(run.id),
                admitted: true,
                reason_code: None,
            },
            GoalRunAdmission::Existing(run) => Self {
                run_id: Some(run.id),
                admitted: false,
                reason_code: Some("already_running"),
            },
            GoalRunAdmission::Skipped(reason) => Self {
                run_id: None,
                admitted: false,
                reason_code: Some(skip_reason_code(reason)),
            },
        }
    }
}

fn skip_reason_code(reason: GoalRunSkipReason) -> &'static str {
    match reason {
        GoalRunSkipReason::NoActiveRepositoryThread => "no_active_repository_thread",
        GoalRunSkipReason::RunStillActive | GoalRunSkipReason::RunAlreadyQueued => {
            "already_running"
        }
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    use exec_domain::goal::GoalSlug;
    use exec_domain::store::goals::{CreateGoal, GoalOrigin, GoalRunAdmission, GoalRunSkipReason};
    use exec_domain::VerifiedPrincipal;

    use super::{start, RunStartArgs, RunStartOutcome, DEFAULT_MAX_RUN_SECONDS};
    use crate::dispatch::RequestContext;

    static NEXT_SCRATCH_ID: AtomicU64 = AtomicU64::new(0);

    fn scratch_root() -> PathBuf {
        let unique = NEXT_SCRATCH_ID.fetch_add(1, Ordering::Relaxed);
        let directory =
            std::env::temp_dir().join(format!("execd-run-start-{}-{unique}", std::process::id(),));
        std::fs::create_dir_all(&directory).unwrap();
        directory
    }

    fn seeded_daemon() -> (crate::boot::Daemon, PathBuf) {
        let worktree = scratch_root().join("worktree");
        let worktree_path = worktree.to_string_lossy().into_owned();
        fs::create_dir_all(&worktree).unwrap();
        let daemon = crate::boot::boot(&scratch_root()).unwrap();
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
        let slug = GoalSlug::parse("reduce-failures").unwrap();
        daemon
            .services
            .store
            .create_goal(&CreateGoal {
                id: "goal-1",
                user_id: "user-1",
                organization_id: "",
                repository_id: "repository-1",
                slug: &slug,
                title: "Reduce failures",
                objective: "Make the suite reliable.",
                origin: GoalOrigin::Plan,
                now_ms: 1,
            })
            .unwrap();
        (daemon, worktree)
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
        }
    }

    #[test]
    fn start_request_is_strict_and_never_accepts_a_lane() {
        assert!(serde_json::from_value::<RunStartArgs>(serde_json::json!({
            "goal_id": "goal-1", "request_id": "request-1"
        }))
        .is_ok());
        assert!(serde_json::from_value::<RunStartArgs>(serde_json::json!({
            "goal_id": "goal-1", "request_id": "request-1", "lane": "running"
        }))
        .is_err());
    }

    #[test]
    fn unavailable_repository_thread_is_a_finite_start_outcome() {
        let outcome = RunStartOutcome::from(GoalRunAdmission::Skipped(
            GoalRunSkipReason::NoActiveRepositoryThread,
        ));
        assert_eq!(outcome.run_id, None);
        assert!(!outcome.admitted);
        assert_eq!(outcome.reason_code, Some("no_active_repository_thread"));
    }

    #[test]
    fn start_admits_the_owned_goal_in_its_existing_repository_thread() {
        let (daemon, worktree) = seeded_daemon();
        let result = start(
            &daemon.services,
            &context(),
            RunStartArgs {
                goal_id: "goal-1".to_string(),
                request_id: "request-1".to_string(),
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
        assert_eq!(run.thread_id, "thread-1");
        assert_eq!(run.parent_conversation_id, None);
        assert_eq!(run.max_run_seconds, DEFAULT_MAX_RUN_SECONDS);
        let artifacts = worktree
            .join(".exec/goals/reduce-failures/runs")
            .join(&run.id);
        assert_eq!(
            fs::read_to_string(artifacts.join("tasks.md")).unwrap(),
            "# Tasks\n\n1. Make the suite reliable.\n"
        );
        assert!(artifacts.join("brief.md").is_file());
        assert!(artifacts.join("state.json").is_file());
        assert!(artifacts.join("journal").is_dir());
        // This test boots a real daemon, so the run job pump is live and owns
        // the job state the moment the row exists. It will claim the job and,
        // with no harness available in a unit test, terminally fail it. Any
        // assertion on that state races the pump and is meaningless.
        //
        // The contract under test is that starting a Goal ENQUEUES a run job
        // for the run. That is proven by the row existing. The job state
        // machine itself is covered deterministically, without a live pump, in
        // exec-domain store::goals::run_job_activation_tests.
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
            "starting a Goal must enqueue exactly one run job"
        );

        let repeated = start(
            &daemon.services,
            &context(),
            RunStartArgs {
                goal_id: "goal-1".to_string(),
                request_id: "request-1".to_string(),
            },
        )
        .unwrap();
        assert_eq!(repeated["runId"], run.id);
        assert!(!repeated["admitted"].as_bool().unwrap());
        let _ = fs::remove_dir_all(worktree);
    }
}
