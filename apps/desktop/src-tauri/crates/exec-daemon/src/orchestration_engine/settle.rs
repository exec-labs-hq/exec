//! Settlement pass (`O3.1`, `O3.2b`, `OR.1`, `OR.4`):
//! - Downgrades `settling` workers' MCP capability to `readback` (`OR.1`).
//! - Confirms session/process-group quiescence before revoking the capability and
//!   calling `OrchestrationService::finalize` (`T3b`), or records
//!   `quiescence_unconfirmed` while keeping the write lease held (`settle_quiescence`).

use exec_domain::orchestration::service::{Ending, OrchestrationService};
use exec_domain::store::Store;

pub use super::executor_managed::{on_managed_turn_ended, TurnEndOutcome};
use super::executor_select::SwarmExecutors;
pub(super) use super::turn_completion::insert_fallback_result;
use super::worker_issuer;

/// Grace period (20 s) a `settling` worker has to end its turn before its session is closed.
pub const QUIESCENCE_GRACE_MS: i64 = 20_000;
/// Total timeout (30 s: 20 s grace + 10 s confirm) before `quiescence_unconfirmed`.
pub const QUIESCENCE_TIMEOUT_MS: i64 = 30_000;

#[derive(Debug, Clone)]
struct SettlingWorker {
    worker_id: String,
    generation: i64,
    interface_mode: String,
    child_conversation_id: Option<String>,
    terminal_slot_id: Option<String>,
    updated_at_ms: i64,
}

/// Advance all `settling` workers: downgrade capability to `readback`, check
/// quiescence, and either finalize (`T3b`) or fail with `quiescence_unconfirmed`.
pub fn pass(
    store: &Store,
    service: &OrchestrationService,
    executors: &SwarmExecutors,
    now_ms: i64,
) -> Result<u32, String> {
    let mut finalized_count = reconcile_managed_turns(store, service, executors, now_ms)?;
    let settling = list_settling_workers(store)?;
    for item in settling {
        // External liveness belongs to the MCP session. Closing that session requests durable tree stop;
        // no managed session or process group exists to probe for this root.
        if item.interface_mode == "external" {
            continue;
        }
        let cap_id = item
            .child_conversation_id
            .as_deref()
            .unwrap_or(&item.worker_id);
        let _ = worker_issuer::downgrade_to_readback(store, cap_id, now_ms);

        // Let the worker finish its last words (closing now records an interrupted turn), up to the grace.
        if item.interface_mode != "terminal"
            && now_ms.saturating_sub(item.updated_at_ms) < QUIESCENCE_GRACE_MS
            && executors.managed.has_open_turn(cap_id).unwrap_or(false)
        {
            continue;
        }

        let quiescent = if item.interface_mode == "terminal" {
            let slot = item.terminal_slot_id.as_deref().unwrap_or(&item.worker_id);
            executors.terminal.is_quiescent(slot)
        } else {
            executors.managed.is_quiescent(cap_id)
        };

        match quiescent {
            Ok(true) => {
                let _ = worker_issuer::revoke_capability(store, cap_id, now_ms);
                let _ =
                    service.finalize(&item.worker_id, item.generation, Ending::Reported, now_ms);
                finalized_count = finalized_count.saturating_add(1);
            }
            Ok(false) => {
                let elapsed = now_ms.saturating_sub(item.updated_at_ms);
                if elapsed >= QUIESCENCE_GRACE_MS {
                    if item.interface_mode == "terminal" {
                        let slot = item.terminal_slot_id.as_deref().unwrap_or(&item.worker_id);
                        let _ = executors.terminal.terminate_process_group(slot);
                    } else {
                        let _ = executors.managed.stop_session(cap_id, false);
                    }
                }
                if elapsed >= QUIESCENCE_TIMEOUT_MS {
                    let _ = worker_issuer::revoke_capability(store, cap_id, now_ms);
                    record_quiescence_unconfirmed(
                        service,
                        &item.worker_id,
                        item.generation,
                        now_ms,
                    )?;
                    finalized_count = finalized_count.saturating_add(1);
                }
            }
            Err(_) => {
                let _ = worker_issuer::revoke_capability(store, cap_id, now_ms);
                record_quiescence_unconfirmed(service, &item.worker_id, item.generation, now_ms)?;
                finalized_count = finalized_count.saturating_add(1);
            }
        }
    }
    Ok(finalized_count)
}

fn list_settling_workers(store: &Store) -> Result<Vec<SettlingWorker>, String> {
    let guard = store.lock_connection()?;
    let sql = "SELECT w.id, a.generation, a.interface_mode,
                      a.child_conversation_id, a.terminal_slot_id, w.updated_at_ms
                 FROM orchestration_workers AS w
                 JOIN orchestration_worker_attempts AS a
                   ON a.worker_id = w.id AND a.generation = w.current_generation
                WHERE w.state = 'active' AND w.turn_phase = 'settling' AND a.state = 'running'
                ORDER BY w.updated_at_ms ASC, w.id ASC";
    let mut stmt = guard.prepare(sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(SettlingWorker {
                worker_id: r.get(0)?,
                generation: r.get(1)?,
                interface_mode: r.get(2)?,
                child_conversation_id: r.get(3)?,
                terminal_slot_id: r.get(4)?,
                updated_at_ms: r.get(5)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

/// Fail the attempt with `quiescence_unconfirmed` while deliberately keeping
/// `worktree_write_leases` held (`OR.1` / `REV-001`).
fn record_quiescence_unconfirmed(
    service: &OrchestrationService,
    worker_id: &str,
    generation: i64,
    now_ms: i64,
) -> Result<(), String> {
    service
        .finalize(worker_id, generation, Ending::QuiescenceUnconfirmed, now_ms)
        .map(|_| ())
        .map_err(|error| error.code.to_string())
}

pub(super) type WorkerFacts = (String, String, String, String, String, Option<String>);

pub(super) fn active_worker_facts(
    store: &Store,
    worker_id: &str,
    generation: i64,
) -> Result<Option<WorkerFacts>, String> {
    let guard = store.lock_connection()?;
    let sql = "SELECT w.run_id, COALESCE(w.path, '/root'),
                      COALESCE(w.parent_worker_id, ''), COALESCE(pw.path, '/root'),
                      CASE WHEN w.state = 'active' AND COALESCE(w.turn_phase, 'running') = 'settling'
                           THEN 'settling' ELSE w.state END,
                      a.child_conversation_id
                 FROM orchestration_workers AS w
                 JOIN orchestration_worker_attempts AS a
                   ON a.worker_id = w.id AND a.generation = ?2
                 LEFT JOIN orchestration_workers AS pw ON pw.id = w.parent_worker_id
                WHERE w.id = ?1 AND w.current_generation = ?2";
    Ok(guard
        .query_row(sql, (worker_id, generation), |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
            ))
        })
        .ok())
}

pub(super) fn mark_worker_settling(
    store: &Store,
    worker_id: &str,
    now_ms: i64,
) -> Result<(), String> {
    let guard = store.lock_connection()?;
    guard
        .execute(
            "UPDATE orchestration_workers
                SET turn_phase = 'settling', updated_at_ms = ?2
              WHERE id = ?1 AND state = 'active'",
            (worker_id, now_ms),
        )
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn reconcile_managed_turns(
    store: &Store,
    service: &OrchestrationService,
    executors: &SwarmExecutors,
    now_ms: i64,
) -> Result<u32, String> {
    let active: Vec<(String, i64, String)> = {
        let guard = store.lock_connection()?;
        let sql = "SELECT w.id, a.generation, a.child_conversation_id
                     FROM orchestration_workers AS w
                     JOIN orchestration_worker_attempts AS a
                       ON a.worker_id = w.id AND a.generation = w.current_generation
                    WHERE w.state = 'active' AND COALESCE(w.turn_phase, 'running') = 'running'
                      AND a.state = 'running' AND a.interface_mode = 'managed'
                      AND a.child_conversation_id IS NOT NULL";
        let mut stmt = guard.prepare(sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?
    };
    let mut settled = 0u32;
    for (wid, gen, cid) in active {
        let sandbox = store.orchestration_sandbox_worker(&cid)?;
        let (open, last, text): (i64, Option<String>, Option<String>) = store
            .lock_connection()?
            .query_row(
                "SELECT (SELECT COUNT(*) FROM conversation_turns WHERE conversation_id = ?1 AND terminal_state IS NULL),
                        (SELECT terminal_state FROM conversation_turns WHERE conversation_id = ?1 ORDER BY ordinal DESC LIMIT 1),
                        (SELECT text_content FROM conversation_items
                          WHERE conversation_id = ?1 AND kind = 'assistant_message'
                            AND turn_id = (SELECT id FROM conversation_turns
                                           WHERE conversation_id = ?1 ORDER BY ordinal DESC LIMIT 1)
                          ORDER BY sequence DESC LIMIT 1)",
                [&cid],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap_or((0, None, None));
        if open > 0 {
            continue;
        }
        match last.as_deref() {
            Some("completed") => {
                if sandbox.is_some() && !executors.managed.is_turn_quiescent(&cid).unwrap_or(false)
                {
                    continue;
                }
                let text = text.as_deref();
                on_managed_turn_ended(store, service, executors, &wid, gen, false, text, now_ms)?;
            }
            Some("failed" | "cancelled") => {
                if sandbox.is_some() && executors.managed.stop_session(&cid, false).is_err() {
                    continue;
                }
                let _ = worker_issuer::revoke_capability(store, &cid, now_ms);
                let _ = service.finalize(&wid, gen, Ending::Failed("turn_failed"), now_ms);
                settled = settled.saturating_add(1);
            }
            _ => {}
        }
    }
    Ok(settled)
}

#[cfg(test)]
#[path = "settle_quiescence_tests.rs"]
mod tests;
