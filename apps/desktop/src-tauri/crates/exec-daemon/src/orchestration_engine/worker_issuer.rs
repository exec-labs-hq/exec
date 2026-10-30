//! Capability issuance, readback downgrade, and revocation for swarm workers (`O3.2b`, `OR.1`, `OR.5`).
//!
//! `T1` (`orchestration_delegate_admit`) never issues an MCP capability. Instead,
//! `T5` (`orchestration_bind`) atomically moves the attempt from `admitting` to
//! `running`, binds its conversation or terminal slot, and mints the capability
//! token before the worker receives its opening prompt. When the worker enters
//! `settling`, its capability is downgraded to `readback` (15 minutes) so it can
//! replay its committed result call without mutating the tree, and `T3b`
//! (`finalize`) revokes the capability once process quiescence is confirmed.

use exec_domain::orchestration::role_snapshot::SnapshotCandidate;
use exec_domain::orchestration::types::OrchestrationAccess;
use exec_domain::store::mcp_capabilities::CapabilityGrant;
use exec_domain::store::orchestration::Bind;
use exec_domain::store::Store;

/// Active worker tools capability lifetime (12 hours).
pub const WORKER_TOOLS_LEASE_MS: i64 = 12 * 60 * 60 * 1000;

/// Settling/readback capability lifetime (15 minutes) for idempotent result replay.
pub const WORKER_READBACK_LEASE_MS: i64 = 15 * 60 * 1000;

/// Execute `T5`: atomically bind `(worker_id, generation)` to `conversation_id`
/// (and optional `terminal_slot_id`), transition the attempt to `running` and
/// the worker to `active`, and mint its MCP capability when `issue_tools` is true.
pub fn bind_and_issue(
    store: &Store,
    worker_id: &str,
    generation: i64,
    conversation_id: &str,
    terminal_slot_id: Option<&str>,
    issue_tools: bool,
    now_ms: i64,
) -> Result<Bind, String> {
    ensure_worker_conversation_row(store, worker_id, conversation_id, now_ms)?;
    let tools_until_ms = issue_tools.then(|| now_ms.saturating_add(WORKER_TOOLS_LEASE_MS));
    store.orchestration_bind(
        worker_id,
        generation,
        conversation_id,
        terminal_slot_id,
        tools_until_ms,
        now_ms,
    )
}

/// Downgrade a settling worker's MCP capability to `OrchestrationAccess::Readback`
/// so it can only replay its committed `orchestration_send(kind="result")` receipt.
pub fn downgrade_to_readback(
    store: &Store,
    conversation_id: &str,
    now_ms: i64,
) -> Result<bool, String> {
    let until_ms = now_ms.saturating_add(WORKER_READBACK_LEASE_MS);
    store.downgrade_conversation_capability_to_readback(conversation_id, until_ms)
}

/// Revoke a worker's MCP capability token once quiescence is confirmed and the
/// attempt is finalized.
pub fn revoke_capability(store: &Store, conversation_id: &str, now_ms: i64) -> Result<(), String> {
    store.revoke_conversation_capability(conversation_id, now_ms)
}

/// Issue a root `Delegate` capability for a Loop Run conversation (including Pi)
/// and ensure its `/root` orchestrator row exists in `orchestration_workers`.
pub fn issue_loop_run_delegate_capability(
    store: &Store,
    user_id: &str,
    thread_id: &str,
    run_id: &str,
    conversation_id: &str,
    now_ms: i64,
) -> Result<String, String> {
    ensure_conversation_row(store, user_id, thread_id, conversation_id, "pi", now_ms)?;
    {
        let guard = store.lock_connection()?;
        let _ = guard.execute(
            "INSERT OR IGNORE INTO runs(
               id, user_id, organization_id, repository_id, attempt_no, trigger, thread_id,
               parent_conversation_id, phase, brief_snapshot, max_run_seconds,
               report_timestamp_ms, created_at_ms, updated_at_ms
             )
             SELECT ?1, ?2, '', COALESCE(repository_id, 'repo-1'), 1, 'manual', ?3, ?4,
                    'running', 'Loop Run', 3600, ?5, ?5, ?5
               FROM threads WHERE id = ?3",
            (run_id, user_id, thread_id, conversation_id, now_ms),
        );
    }
    let grant = CapabilityGrant {
        run_id: Some(run_id.to_string()),
        orchestration: OrchestrationAccess::Delegate,
        deadline_at_ms: now_ms.saturating_add(WORKER_TOOLS_LEASE_MS),
    };
    store.issue_conversation_capability(user_id, thread_id, conversation_id, &grant, now_ms)
}

pub fn ensure_worker_conversation_row(
    store: &Store,
    worker_id: &str,
    conversation_id: &str,
    now_ms: i64,
) -> Result<(), String> {
    let row: Option<(String, String, String)> = {
        let guard = store.lock_connection()?;
        guard
            .query_row(
                "SELECT run.user_id, run.thread_id, COALESCE(a.harness_id, 'codex')
                   FROM orchestration_workers AS w
                   JOIN runs AS run ON run.id = w.run_id
                   LEFT JOIN orchestration_worker_attempts AS a
                     ON a.worker_id = w.id AND a.generation = w.current_generation
                  WHERE w.id = ?1",
                (worker_id,),
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .ok()
    };
    if let Some((user_id, thread_id, harness_id)) = row {
        ensure_conversation_row(
            store,
            &user_id,
            &thread_id,
            conversation_id,
            &harness_id,
            now_ms,
        )?;
    }
    Ok(())
}

pub fn ensure_conversation_row(
    store: &Store,
    user_id: &str,
    thread_id: &str,
    conversation_id: &str,
    harness_id: &str,
    now_ms: i64,
) -> Result<(), String> {
    let guard = store.lock_connection()?;
    let _ = guard.execute(
        "INSERT OR IGNORE INTO conversations(
           id, thread_id, user_id, title, harness_id, title_source, created_at, updated_at
         ) VALUES (?1, ?2, ?3, 'Worker', ?4, 'generated', ?5, ?5)",
        (conversation_id, thread_id, user_id, harness_id, now_ms),
    );
    Ok(())
}

pub fn update_attempt_candidate(
    store: &Store,
    worker_id: &str,
    generation: i64,
    c: &SnapshotCandidate,
) -> Result<(), String> {
    store
        .lock_connection()?
        .execute(
            "UPDATE orchestration_worker_attempts
                SET candidate_position=?3, interface_mode=?4, harness_id=?5, model_id=?6, model_effort=?7
              WHERE worker_id=?1 AND generation=?2 AND state='admitting'",
            (
                worker_id,
                generation,
                c.position,
                &c.mode,
                &c.agent,
                &c.model,
                &c.effort,
            ),
        )
        .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn record_prepared_conversation(
    store: &Store,
    worker_id: &str,
    generation: i64,
    conversation_id: &str,
    now_ms: i64,
) -> Result<(), String> {
    ensure_worker_conversation_row(store, worker_id, conversation_id, now_ms)?;
    store
        .lock_connection()?
        .execute(
            "UPDATE orchestration_worker_attempts SET child_conversation_id=?3
              WHERE worker_id=?1 AND generation=?2 AND state='admitting'",
            (worker_id, generation, conversation_id),
        )
        .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn revert_pre_start_bind(
    store: &Store,
    worker_id: &str,
    generation: i64,
    now_ms: i64,
) -> Result<(), String> {
    let _ = revoke_capability(store, worker_id, now_ms);
    let guard = store.lock_connection()?;
    guard
        .execute(
            "UPDATE orchestration_worker_attempts
                SET state='admitting', started_at_ms=NULL, child_conversation_id=NULL,
                    terminal_slot_id=NULL, may_have_mutated=0
              WHERE worker_id=?1 AND generation=?2",
            (worker_id, generation),
        )
        .map_err(|e| e.to_string())?;
    guard
        .execute(
            "UPDATE orchestration_workers
                SET state='starting', status_state='starting', turn_phase='running'
              WHERE id=?1 AND current_generation=?2",
            (worker_id, generation),
        )
        .map_err(|e| e.to_string())?;
    Ok(())
}
