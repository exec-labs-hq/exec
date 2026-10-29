//! T5: bind an admitted attempt to the session that does the work.
//!
//! Identity comes before the first prompt: the same transaction that moves the
//! attempt to running also issues the session's tool capability, so a worker can
//! never act before it can prove who it is. A stale binder loses.

use rusqlite::{params, OptionalExtension, Transaction, TransactionBehavior};

use super::admission_support::record_observation;
use crate::orchestration::types::OrchestrationAccess;
use crate::store::mcp_capabilities::{issue_in, CapabilityGrant};
use crate::store::{db_error, Store};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Bind {
    /// Another binder, a stop, or a newer attempt got there first.
    Stale,
    /// Bound. The secret is the session's one chance to learn its capability, when it has tools.
    Bound { secret: Option<String> },
}

/// Move `admitting` to `running` for exactly this generation. Returns whether it moved.
///
/// This is the moment a worker becomes visible and the moment it could start
/// writing, which is why `may_have_mutated` is set here for a mutation-capable
/// worker rather than when a write is observed. Exec cannot see individual
/// writes, and assuming none happened is the assumption that loses somebody's changes.
fn bind_attempt(
    transaction: &Transaction<'_>,
    worker_id: &str,
    generation: i64,
    conversation_id: Option<&str>,
    terminal_slot_id: Option<&str>,
    now_ms: i64,
) -> Result<bool, String> {
    let run_id: Option<String> = transaction
        .query_row(
            "SELECT run_id FROM orchestration_workers WHERE id=?1",
            [worker_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(db_error)?;
    if let Some(run_id) = run_id {
        if !crate::store::mcp_clients::fence_run(transaction, &run_id, now_ms)? {
            return Ok(false);
        }
    }
    let changed = transaction
        .execute(
            "UPDATE orchestration_worker_attempts
             SET state = 'running',
                 child_conversation_id = ?3,
                 terminal_slot_id = ?4,
                 started_at_ms = ?5,
                 may_have_mutated = (
                   SELECT CASE WHEN worker.mutation_capability = 'mutating' THEN 1 ELSE 0 END
                   FROM orchestration_workers AS worker WHERE worker.id = ?1
                 )
             WHERE worker_id = ?1 AND generation = ?2 AND state = 'admitting'",
            params![
                worker_id,
                generation,
                conversation_id,
                terminal_slot_id,
                now_ms
            ],
        )
        .map_err(db_error)?;
    if changed == 0 {
        // Not an error the caller can fix: the attempt was already settled,
        // which happens when a cancellation won the race. Leave it settled.
        return Ok(false);
    }
    transaction
        .execute(
            "UPDATE orchestration_workers SET state = 'active', updated_at_ms = ?2
             WHERE id = ?1 AND current_generation = ?3",
            params![worker_id, now_ms, generation],
        )
        .map_err(db_error)?;
    record_observation(
        transaction,
        worker_id,
        generation,
        now_ms,
        "working",
        None,
        None,
    )?;
    Ok(true)
}

impl Store {
    /// Bind without a tool capability: a session that is not an agent of the swarm.
    pub fn bind_worker_attempt(
        &self,
        worker_id: &str,
        generation: i64,
        conversation_id: Option<&str>,
        terminal_slot_id: Option<&str>,
        now_ms: i64,
    ) -> Result<(), String> {
        let mut guard = self.lock_connection()?;
        let transaction = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        bind_attempt(
            &transaction,
            worker_id,
            generation,
            conversation_id,
            terminal_slot_id,
            now_ms,
        )?;
        transaction.commit().map_err(db_error)
    }

    /// Bind and, when `tools_until_ms` is given, issue the session's orchestration capability
    /// in the same transaction. A lead gets `delegate` and a leaf `member`.
    ///
    /// A terminal agent that cannot call tools passes `None` and gets no capability.
    pub fn orchestration_bind(
        &self,
        worker_id: &str,
        generation: i64,
        conversation_id: &str,
        terminal_slot_id: Option<&str>,
        tools_until_ms: Option<i64>,
        now_ms: i64,
    ) -> Result<Bind, String> {
        let mut guard = self.lock_connection()?;
        let transaction = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let bound = bind_attempt(
            &transaction,
            worker_id,
            generation,
            Some(conversation_id),
            terminal_slot_id,
            now_ms,
        )?;
        if !bound {
            return Ok(Bind::Stale);
        }
        let secret = match tools_until_ms {
            None => None,
            Some(deadline_at_ms) => {
                let (user_id, thread_id, run_id, role): (String, String, String, String) = transaction
                    .query_row(
                        "SELECT run.user_id, run.thread_id, run.id, worker.role
                         FROM orchestration_workers AS worker JOIN runs AS run ON run.id = worker.run_id
                         WHERE worker.id = ?1",
                        params![worker_id],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                    )
                    .map_err(db_error)?;
                let orchestration = if role == "orchestrator" {
                    OrchestrationAccess::Delegate
                } else {
                    OrchestrationAccess::Member
                };
                Some(issue_in(
                    &transaction,
                    &user_id,
                    &thread_id,
                    conversation_id,
                    &CapabilityGrant {
                        run_id: Some(run_id),
                        orchestration,
                        deadline_at_ms,
                    },
                    now_ms,
                )?)
            }
        };
        transaction.commit().map_err(db_error)?;
        Ok(Bind::Bound { secret })
    }
}
