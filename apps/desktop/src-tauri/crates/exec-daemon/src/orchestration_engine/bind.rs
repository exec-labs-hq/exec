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

use exec_domain::orchestration::service::OrchestrationService;
use exec_domain::store::orchestration::Bind;
use exec_domain::store::Store;

use super::executor_select::{managed_launch_request, SwarmExecutors};
use super::launch::{build_opening_for_candidate, list_admitting_attempts, snapshot_candidates};
use super::worker_issuer;

#[path = "bind_failure.rs"]
mod failure;

#[cfg(test)]
#[path = "bind_capacity_tests.rs"]
mod capacity_tests;

#[cfg(test)]
#[path = "bind_failure_tests.rs"]
mod failure_tests;

#[cfg(test)]
#[path = "bind_personal_stop_tests.rs"]
mod personal_stop_tests;

#[cfg(test)]
#[path = "bind_failure_atomic_tests.rs"]
mod failure_atomic_tests;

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
        // A full Host would only make this bind be taken back, minting and revoking a
        // capability each pass. The attempt stays admitting and counted until room frees.
        if !executors
            .managed
            .has_session_room(&attempt.user_id, &conversation_id)
        {
            continue;
        }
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
        let req = managed_launch_request(&attempt, candidate, conversation_id.clone());
        match executors
            .managed
            .start_prepared_worker(&req, secret.as_deref(), &opening, now_ms)
        {
            Ok(()) => {
                bound_count = bound_count.saturating_add(1);
                service.announce_change(&attempt.run_id);
            }
            Err(err) => {
                // The Host filled between the check and the create. Nothing was created,
                // so take this bind back whole; a stop that owns the worker declines it.
                if err.is_capacity_wait()
                    && store.orchestration_defer_bind(
                        &attempt.worker_id,
                        attempt.generation,
                        &conversation_id,
                        now_ms,
                    )?
                {
                    continue;
                }
                if store
                    .orchestration_sandbox_worker(&conversation_id)?
                    .is_some()
                    && executors
                        .managed
                        .stop_session(&conversation_id, false)
                        .is_err()
                {
                    failure::settle_sandbox_launch(store, &attempt, now_ms)?;
                    continue;
                }
                // Stop ownership and every failure write are decided in one transaction.
                failure::record(service, &attempt, &conversation_id, &err, now_ms)?;
            }
        }
    }
    Ok(bound_count)
}
