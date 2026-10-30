//! Close pass (`O3.1`, `O3.2`, `OR.1`, `OR.16`): sweeps pending stop operations,
//! terminates terminal worker process groups at most once, revokes capabilities,
//! and reaps failed/stopped `.rsi/` child worktrees.

use exec_domain::orchestration::service::OrchestrationService;
use exec_domain::store::Store;

use super::executor_select::SwarmExecutors;
use super::worker_issuer;

/// Sweep all pending stop operations, terminate any stopped/failed terminal
/// process groups once, and reap prunable `.rsi/` child worktrees.
pub fn pass(
    store: &Store,
    service: &OrchestrationService,
    executors: &SwarmExecutors,
    now_ms: i64,
) -> Result<u32, String> {
    let operations = store.pending_stop_operations()?;
    let mut closed_targets = 0u32;

    for op in operations {
        for target in &op.targets {
            let (cid, slot) = attempt_bindings(store, &target.worker_id, target.generation)?;
            let stopped = if let Some(slot) = slot.as_deref() {
                executors.terminal.terminate_process_group(slot).is_ok()
                    && matches!(executors.terminal.is_quiescent(slot), Ok(true))
            } else if let Some(cid) = cid.as_deref() {
                executors.managed.stop_session(cid, false).is_ok()
                    && matches!(executors.managed.is_quiescent(cid), Ok(true))
            } else {
                // No native session was ever bound to this attempt.
                true
            };
            if !stopped {
                continue;
            }
            worker_issuer::revoke_capability(
                store,
                cid.as_deref().unwrap_or(&target.worker_id),
                now_ms,
            )?;
            let settled =
                store.settle_confirmed_worker_stop(&target.worker_id, target.generation, now_ms)?;
            if settled {
                closed_targets = closed_targets.saturating_add(1);
            }
        }
        store.complete_stop_operation(&op.operation_id, now_ms)?;
    }

    for (worker_id, slot) in ended_terminal_slots(store)? {
        let _ = worker_issuer::revoke_capability(store, &worker_id, now_ms);
        if executors
            .terminal
            .terminate_process_group(&slot)
            .unwrap_or(false)
        {
            closed_targets = closed_targets.saturating_add(1);
        }
    }

    let _ = service.reap_worktrees(now_ms);
    Ok(closed_targets)
}

fn attempt_bindings(
    store: &Store,
    worker_id: &str,
    generation: i64,
) -> Result<(Option<String>, Option<String>), String> {
    let guard = store.lock_connection()?;
    guard
        .query_row(
            "SELECT child_conversation_id, terminal_slot_id
               FROM orchestration_worker_attempts
              WHERE worker_id = ?1 AND generation = ?2",
            (worker_id, generation),
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|error| error.to_string())
}

fn ended_terminal_slots(store: &Store) -> Result<Vec<(String, String)>, String> {
    let guard = store.lock_connection()?;
    let mut stmt = guard
        .prepare(
            "SELECT worker_id, terminal_slot_id
               FROM orchestration_worker_attempts
              WHERE state IN ('stopped', 'failed')
                AND terminal_slot_id IS NOT NULL
              ORDER BY worker_id ASC, generation ASC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}
