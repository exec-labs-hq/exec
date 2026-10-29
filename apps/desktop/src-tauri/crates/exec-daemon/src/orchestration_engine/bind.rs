//! Bind pass (`O3.1`, `O3.2b`, `OR.5`): completes `T5` (`orchestration_bind`) and
//! delivers the opening prompt to prepared managed sessions.
//!
//! Strict ordering invariant (`bind_order`):
//! 1. `launch::pass` creates the managed conversation row idempotently by
//!    `request_key` and records `child_conversation_id` on the `admitting` attempt.
//! 2. `bind::pass` executes `T5` (`worker_issuer::bind_and_issue`), which
//!    atomically moves the attempt to `running`, the worker to `active`, and
//!    mints the `mcp_conversation_capabilities` row.
//! 3. Only after `T5` commits does `bind::pass` call `deliver_prompt`, ensuring
//!    any immediate tool call from the agent's first turn finds a valid capability.

use exec_domain::orchestration::service::{Ending, OrchestrationService};
use exec_domain::store::orchestration::Bind;
use exec_domain::store::Store;

use super::executor_select::SwarmExecutors;
use super::launch::{build_opening_for_candidate, list_admitting_attempts, snapshot_candidates};
use super::worker_issuer;

#[path = "bind_failure.rs"]
mod failure;

#[cfg(test)]
#[path = "bind_failure_tests.rs"]
mod failure_tests;

/// Bind every prepared managed attempt (`T5`) and deliver its opening brief.
pub fn pass(
    store: &Store,
    service: &OrchestrationService,
    executors: &SwarmExecutors,
    now_ms: i64,
) -> Result<u32, String> {
    let attempts = list_admitting_attempts(store)?;
    let mut bound_count = 0u32;
    for attempt in attempts {
        let Some(conversation_id) = attempt.child_conversation_id.clone() else {
            continue;
        };
        let (snapshot, candidates) = snapshot_candidates(&attempt);
        let candidate = candidates
            .iter()
            .find(|c| c.position == attempt.candidate_position)
            .or_else(|| candidates.first());
        let Some(candidate) = candidate else {
            continue;
        };
        let opening = build_opening_for_candidate(&attempt, snapshot.as_ref(), candidate);
        let bind = worker_issuer::bind_and_issue(
            store,
            &attempt.worker_id,
            attempt.generation,
            &conversation_id,
            None,
            true,
            now_ms,
        )?;
        let Bind::Bound { secret } = bind else {
            continue;
        };
        executors
            .managed
            .bind_token(&conversation_id, secret.as_deref());
        match executors
            .managed
            .deliver_prompt(&conversation_id, &opening, now_ms)
        {
            Ok(()) => {
                bound_count = bound_count.saturating_add(1);
                service.announce_change(&attempt.run_id);
            }
            Err(err) => {
                // A failed startup has no native transcript to explain it.
                // Recording copy must not prevent credential revocation or settlement.
                let _ = failure::record(store, &attempt, &conversation_id, &err, now_ms);
                let _ = worker_issuer::revoke_capability(store, &conversation_id, now_ms);
                let _ = service.finalize(
                    &attempt.worker_id,
                    attempt.generation,
                    Ending::Failed(err.code),
                    now_ms,
                );
            }
        }
    }
    Ok(bound_count)
}
