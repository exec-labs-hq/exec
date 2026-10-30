//! Terminal executor port and supervised PTY implementation.

use exec_domain::orchestration::eligibility::terminal_agent_tier;
use exec_domain::orchestration::message::Outcome;
use exec_domain::orchestration::service::{Ending, OrchestrationService};
use exec_domain::orchestration::terminal::{
    classify_prompt, exit_summary, launch_prompt, Activity, PromptKind,
};
use exec_domain::sessions::spec::{validate_opening_prompt_bytes, SpecError};
use exec_domain::store::Store;

use super::executor_select::ExecutorError;
use super::settle::{active_worker_facts, insert_fallback_result, mark_worker_settling};
use super::worker_issuer;

#[path = "terminal_observer.rs"]
mod production_observer;

#[cfg(all(test, unix))]
#[path = "production_terminal_tests.rs"]
mod production_terminal_tests;

/// Deterministic PTY slot identifier for a terminal worker attempt.
pub fn terminal_slot_id(worker_id: &str, generation: i64) -> String {
    format!("worker-{worker_id}-g{generation}")
}

/// Whether a terminal agent receives MCP orchestration tools (`"tools"` tier).
pub fn terminal_supports_tools(agent_id: &str) -> bool {
    terminal_agent_tier(agent_id) == "tools"
}

/// Format a rendered canonical message envelope as one composer paste followed by Enter (`\r`).
pub fn format_composer_input(rendered_envelope: &str) -> String {
    let trimmed = rendered_envelope.trim_end_matches(['\r', '\n']);
    let mut payload = String::with_capacity(trimmed.len() + 1);
    payload.push_str(trimmed);
    payload.push('\r');
    payload
}

/// Validate a terminal worker opening prompt before spawning a PTY (`OR.6`, `OR.10`).
pub fn validate_terminal_opening(prompt: &str) -> Result<String, ExecutorError> {
    if let Err(err) = validate_opening_prompt_bytes(prompt, true) {
        return Err(match err {
            SpecError::TooLarge => ExecutorError::non_retryable(
                "agent_not_ready",
                "Terminal worker opening prompt exceeds the 16 KiB CLI limit.",
            ),
            SpecError::Invalid => ExecutorError::non_retryable(
                "agent_not_ready",
                "Terminal opening prompt is invalid.",
            ),
        });
    }
    launch_prompt(prompt).ok_or_else(|| {
        ExecutorError::non_retryable(
            "agent_not_ready",
            "Terminal worker opening prompt cannot be delivered on the command line.",
        )
    })
}

/// Parameters required to spawn a supervised terminal worker PTY.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TerminalLaunchRequest {
    pub user_id: String,
    pub thread_id: String,
    pub run_id: String,
    pub worker_id: String,
    pub generation: i64,
    pub candidate_position: i64,
    pub agent_id: String,
    pub pty_id: String,
    pub prompt: String,
    pub cwd: Option<String>,
    pub mcp_token: Option<String>,
    pub port_offset: Option<u16>,
    /// The worker may change files, so a terminal agent that asks before every edit is told not to.
    pub mutating: bool,
}

/// Port for spawning, typing composer input, checking quiescence, and terminating terminal PTYs.
pub trait TerminalExecutor: Send + Sync {
    fn spawn_terminal(&self, req: &TerminalLaunchRequest, now_ms: i64)
        -> Result<(), ExecutorError>;

    /// Type a rendered composer message (`directive` or `answer`) into a supervised PTY (`Lane D`).
    fn write_composer_input(
        &self,
        pty_id: &str,
        rendered_envelope: &str,
    ) -> Result<String, ExecutorError> {
        let _ = pty_id;
        Ok(format_composer_input(rendered_envelope))
    }

    fn is_quiescent(&self, pty_id: &str) -> Result<bool, ExecutorError>;

    fn terminate_process_group(&self, pty_id: &str) -> Result<bool, ExecutorError>;
}

#[path = "terminal_backend.rs"]
mod backend;
pub use backend::PtyTerminalExecutor;

/// Record a terminal worker's `activity` and `prompt_kind` for `(worker_id, generation)`.
pub fn set_terminal_prompt_state(
    store: &Store,
    worker_id: &str,
    generation: i64,
    activity: Activity,
    prompt_kind: PromptKind,
    now_ms: i64,
) -> Result<bool, String> {
    let changed =
        store.record_terminal_activity(worker_id, generation, activity.as_str(), now_ms)?;
    store
        .lock_connection()?
        .execute(
            "UPDATE orchestration_worker_observations SET reason_code = ?3
              WHERE worker_id = ?1 AND generation = ?2
                AND sequence = (SELECT MAX(sequence) FROM orchestration_worker_observations
                                 WHERE worker_id = ?1 AND generation = ?2)",
            (worker_id, generation, prompt_kind.as_str()),
        )
        .map_err(|e| e.to_string())?;
    Ok(changed)
}

/// Classify terminal output and post a system question to the parent when waiting at a prompt.
pub fn on_terminal_output(
    store: &Store,
    service: &OrchestrationService,
    worker_id: &str,
    generation: i64,
    harness_id: &str,
    screen: &str,
    now_ms: i64,
) -> Result<Option<Activity>, String> {
    let classified = classify_prompt(harness_id, screen)
        .or_else(|| classify_prompt("codex", screen))
        .or_else(|| classify_prompt("claude_code", screen));
    let Some((activity, prompt_kind)) = classified else {
        return Ok(None);
    };
    let changed =
        set_terminal_prompt_state(store, worker_id, generation, activity, prompt_kind, now_ms)?;
    if changed && activity == Activity::WaitingInput {
        if let Some((_, _, parent_id, _, _, _)) = active_worker_facts(store, worker_id, generation)?
        {
            service.wake(&[parent_id.as_str()]);
        }
    }
    Ok(Some(activity))
}

/// Settle a terminal worker on process exit using its screen tail if it did not report via MCP.
#[allow(clippy::too_many_arguments)]
pub fn on_terminal_exit(
    store: &Store,
    service: &OrchestrationService,
    worker_id: &str,
    generation: i64,
    exit_code: Option<i32>,
    screen_tail: &str,
    now_ms: i64,
) -> Result<(), String> {
    let _ = worker_issuer::revoke_capability(store, worker_id, now_ms);
    // A worker that already reported is `settling`. Its process ends because the engine closed
    // it (an interactive CLI never exits on its own), so how it ended says nothing about the work.
    let mut reported = false;
    if let Some((run_id, path, parent_id, parent_path, state, _)) =
        active_worker_facts(store, worker_id, generation)?
    {
        reported = state == "settling";
        if state == "active" {
            let outcome = if exit_code == Some(0) {
                Outcome::Ok
            } else {
                Outcome::Failed
            };
            let summary = exit_summary(exit_code, screen_tail);
            insert_fallback_result(
                store,
                &run_id,
                worker_id,
                generation,
                &path,
                &parent_id,
                &parent_path,
                outcome,
                &summary,
                now_ms,
            )?;
            mark_worker_settling(store, worker_id, now_ms)?;
        }
    }
    let ending = match exit_code {
        _ if reported => Ending::Reported,
        Some(0) => Ending::Reported,
        Some(_) => Ending::Failed("nonzero_exit"),
        None => Ending::Failed("terminated_by_signal"),
    };
    service
        .finalize(worker_id, generation, ending, now_ms)
        .map_err(|error| error.code.to_string())?;
    Ok(())
}
