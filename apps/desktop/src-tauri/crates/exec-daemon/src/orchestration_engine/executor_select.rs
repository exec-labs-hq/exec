//! Candidate selection from frozen `role_snapshot_json`, pre-start fallback,
//! and broad-outage circuit breaker (`O3.2`, `OR.5`, `OR.6`).

use std::sync::Arc;

use exec_domain::orchestration::eligibility::supports_exec_mcp;
use exec_domain::orchestration::role_snapshot::SnapshotCandidate;
use exec_domain::store::orchestration::Bind;
use exec_domain::store::Store;

use super::executor_managed::{
    managed_conversation_id, managed_request_key, validate_managed_opening, ManagedExecutor,
    ManagedLaunchRequest,
};
use super::executor_terminal::{
    terminal_slot_id, terminal_supports_tools, validate_terminal_opening, TerminalExecutor,
    TerminalLaunchRequest,
};
use super::launch::{build_opening_for_candidate, snapshot_candidates, AdmittingAttempt};
use super::worker_issuer::{
    self, record_prepared_conversation, revert_pre_start_bind, update_attempt_candidate,
};

/// Failure returned by a managed or terminal executor.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExecutorError {
    pub code: &'static str,
    pub message: String,
    pub pre_start: bool,
    pub provider_outage: bool,
}

impl ExecutorError {
    pub fn pre_start(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            pre_start: true,
            provider_outage: false,
        }
    }

    /// The Host is full. Nothing was created; the caller defers and retries.
    pub fn capacity_wait(message: impl Into<String>) -> Self {
        Self::pre_start(
            exec_domain::harness_host::runtime::HARNESS_CAPACITY_CODE,
            message,
        )
    }

    pub fn is_capacity_wait(&self) -> bool {
        self.code == exec_domain::harness_host::runtime::HARNESS_CAPACITY_CODE
    }

    pub fn provider_outage(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            pre_start: true,
            provider_outage: true,
        }
    }

    pub fn non_retryable(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            pre_start: false,
            provider_outage: false,
        }
    }
}

pub use super::outage_breaker::{
    OutageBreaker, OUTAGE_COOLDOWN_MS, OUTAGE_THRESHOLD, OUTAGE_WINDOW_MS,
};

/// Paired managed and terminal executors plus the shared outage breaker.
#[derive(Clone)]
pub struct SwarmExecutors {
    pub managed: Arc<dyn ManagedExecutor>,
    pub terminal: Arc<dyn TerminalExecutor>,
    pub breaker: Arc<OutageBreaker>,
}

impl SwarmExecutors {
    pub fn new(managed: Arc<dyn ManagedExecutor>, terminal: Arc<dyn TerminalExecutor>) -> Self {
        Self {
            managed,
            terminal,
            breaker: Arc::new(OutageBreaker::default()),
        }
    }
}

/// Outcome of launching one `admitting` attempt across its snapshot candidates.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LaunchOutcome {
    ManagedPrepared { conversation_id: String },
    TerminalRunning { pty_id: String },
    TerminalStopping,
    DeferredByBreaker,
    Failed { code: &'static str },
}

/// Try each candidate from the frozen snapshot in order until one launches.
pub fn launch_attempt(
    store: &Store,
    executors: &SwarmExecutors,
    attempt: &AdmittingAttempt,
    now_ms: i64,
) -> Result<LaunchOutcome, String> {
    if executors.breaker.is_open(now_ms) {
        return Ok(LaunchOutcome::DeferredByBreaker);
    }
    let (snapshot, candidates) = snapshot_candidates(attempt);
    let mut last_code: &'static str = "no_eligible_agent";

    for candidate in &candidates {
        if !matches!(candidate.mode.as_str(), "managed" | "terminal") {
            return Ok(LaunchOutcome::Failed {
                code: "unsupported_interface_mode",
            });
        }
        if attempt.sandbox_per_run
            && (candidate.mode == "terminal" || !executors.managed.supports_sandbox())
        {
            last_code = "sandbox_worker_unavailable";
            continue;
        }
        update_attempt_candidate(store, &attempt.worker_id, attempt.generation, candidate)?;
        let opening = build_opening_for_candidate(attempt, snapshot.as_ref(), candidate);
        if candidate.mode == "terminal" {
            let prompt = match validate_terminal_opening(&opening) {
                Ok(p) => p,
                Err(err) => return Ok(LaunchOutcome::Failed { code: err.code }),
            };
            let pty_id = terminal_slot_id(&attempt.worker_id, attempt.generation);
            let issue_tools = terminal_supports_tools(&candidate.agent);
            let bind = worker_issuer::bind_and_issue(
                store,
                &attempt.worker_id,
                attempt.generation,
                &attempt.worker_id,
                Some(&pty_id),
                issue_tools,
                now_ms,
            )?;
            let Bind::Bound { secret } = bind else {
                return Ok(LaunchOutcome::Failed {
                    code: "stale_attempt",
                });
            };
            let req = TerminalLaunchRequest {
                user_id: attempt.user_id.clone(),
                thread_id: attempt.thread_id.clone(),
                run_id: attempt.run_id.clone(),
                worker_id: attempt.worker_id.clone(),
                generation: attempt.generation,
                candidate_position: candidate.position,
                agent_id: candidate.agent.clone(),
                pty_id: pty_id.clone(),
                prompt,
                cwd: attempt.child_worktree_path.clone(),
                mcp_token: secret,
                port_offset: attempt.port_offset,
                mutating: super::launch::worker_mutates(attempt, snapshot.as_ref()),
            };
            match executors.terminal.spawn_terminal(&req, now_ms) {
                Ok(()) => {
                    executors.breaker.record_success();
                    return Ok(LaunchOutcome::TerminalRunning { pty_id });
                }
                Err(err) => {
                    if err.pre_start {
                        revert_pre_start_bind(
                            store,
                            &attempt.worker_id,
                            attempt.generation,
                            now_ms,
                        )?;
                    }
                    last_code = err.code;
                    if err.provider_outage && executors.breaker.record_failure(now_ms) {
                        return Ok(LaunchOutcome::DeferredByBreaker);
                    }
                    if !err.pre_start {
                        if let Some((run, path, parent, parent_path, _, _)) =
                            super::settle::active_worker_facts(
                                store,
                                &attempt.worker_id,
                                attempt.generation,
                            )?
                        {
                            super::settle::insert_fallback_result(
                                store,
                                &run,
                                &attempt.worker_id,
                                attempt.generation,
                                &path,
                                &parent,
                                &parent_path,
                                exec_domain::orchestration::message::Outcome::Failed,
                                "The terminal worker could not be supervised.",
                                now_ms,
                            )?;
                        }
                        super::settle::mark_worker_settling(store, &attempt.worker_id, now_ms)?;
                        return Ok(LaunchOutcome::TerminalStopping);
                    }
                }
            }
        } else {
            if let Err(err) = validate_managed_opening(&opening) {
                return Ok(LaunchOutcome::Failed { code: err.code });
            }
            if !supports_exec_mcp(&candidate.agent) {
                last_code = "agent_not_ready";
                continue;
            }
            let request_key =
                managed_request_key(&attempt.worker_id, attempt.generation, candidate.position);
            let conversation_id = managed_conversation_id(&request_key);
            let req = managed_launch_request(attempt, candidate, conversation_id);
            match executors.managed.create_session(&req, now_ms) {
                Ok(created_id) => {
                    executors.breaker.record_success();
                    record_prepared_conversation(
                        store,
                        &attempt.worker_id,
                        attempt.generation,
                        &created_id,
                        now_ms,
                    )?;
                    return Ok(LaunchOutcome::ManagedPrepared {
                        conversation_id: created_id,
                    });
                }
                Err(err) => {
                    last_code = err.code;
                    if err.provider_outage && executors.breaker.record_failure(now_ms) {
                        return Ok(LaunchOutcome::DeferredByBreaker);
                    }
                    if !err.pre_start {
                        return Ok(LaunchOutcome::Failed { code: err.code });
                    }
                }
            }
        }
    }
    Ok(LaunchOutcome::Failed { code: last_code })
}

pub(super) fn managed_launch_request(
    attempt: &AdmittingAttempt,
    candidate: &SnapshotCandidate,
    conversation_id: String,
) -> ManagedLaunchRequest {
    ManagedLaunchRequest {
        user_id: attempt.user_id.clone(),
        thread_id: attempt.thread_id.clone(),
        run_id: attempt.run_id.clone(),
        worker_id: attempt.worker_id.clone(),
        generation: attempt.generation,
        candidate_position: candidate.position,
        agent_id: candidate.agent.clone(),
        model_id: candidate.model.clone(),
        effort: candidate.effort.clone(),
        title: attempt.title.clone(),
        mutating: attempt.mutation_capability == "mutating",
        sandbox_per_run: attempt.sandbox_per_run,
        worktree_override: attempt.child_worktree_path.clone(),
        request_key: managed_request_key(
            &attempt.worker_id,
            attempt.generation,
            candidate.position,
        ),
        conversation_id,
    }
}
