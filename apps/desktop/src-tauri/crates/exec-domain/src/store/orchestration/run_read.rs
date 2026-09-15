use rusqlite::{params, Connection, OptionalExtension};

use super::super::db_error;
use super::types::{PlanDecisionView, RunView};
use super::worker_view::{latest_activity, worker_from_row};

/// One row per worker, joined against the ledger the worker actually writes to.
const RUN_WORKER_QUERY: &str = "
SELECT worker.id, worker.role_id, worker.role_name, worker.planner, worker.title,
       worker.mutation_capability, worker.state, worker.current_generation,
       worker.updated_at_ms,
       attempt.interface_mode, attempt.harness_id, attempt.model_id,
       attempt.child_conversation_id, attempt.state, attempt.failure_code,
       attempt.may_have_mutated, attempt.started_at_ms, attempt.ended_at_ms,
       conversation.state, conversation.updated_at,
       lease.holder_worker_id,
       attempt.activity_state, attempt.activity_at_ms
FROM orchestration_workers AS worker
JOIN orchestration_worker_attempts AS attempt
  ON attempt.worker_id = worker.id AND attempt.generation = worker.current_generation
LEFT JOIN conversations AS conversation
  ON conversation.id = attempt.child_conversation_id AND conversation.deleted_at IS NULL
LEFT JOIN worktree_write_leases AS lease
  ON lease.holder_worker_id = worker.id AND lease.holder_generation = attempt.generation
WHERE worker.run_id = ?1
ORDER BY worker.created_at_ms";

pub fn read_run(
    connection: &Connection,
    user_id: &str,
    thread_id: &str,
    now_ms: i64,
) -> Result<Option<RunView>, String> {
    let run: Option<(String, String, i64)> = connection
        .query_row(
            "SELECT id, parent_conversation_id, created_at_ms FROM orchestration_runs
             WHERE user_id = ?1 AND thread_id = ?2 AND state = 'active'
             ORDER BY created_at_ms DESC LIMIT 1",
            params![user_id, thread_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(db_error)?;
    let Some((run_id, parent_conversation_id, created_at_ms)) = run else {
        return Ok(None);
    };
    let parent_title: String = connection
        .query_row(
            "SELECT title FROM conversations WHERE id = ?1",
            params![parent_conversation_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error)?
        .unwrap_or_else(|| "Chat".to_string());

    let mut statement = connection.prepare(RUN_WORKER_QUERY).map_err(db_error)?;
    let mut workers = statement
        .query_map(params![run_id], |row| worker_from_row(row, now_ms))
        .map_err(db_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_error)?;
    drop(statement);

    for worker in &mut workers {
        if let Some(conversation_id) = &worker.conversation_id {
            worker.last_activity = latest_activity(connection, conversation_id)?;
        }
    }

    let plan_decision = connection
        .query_row(
            "SELECT plan_id, decision, decided_by, decided_at_ms, skip_reason
             FROM orchestration_plan_decisions WHERE run_id = ?1",
            params![run_id],
            |row| {
                Ok(PlanDecisionView {
                    plan_id: row.get(0)?,
                    decision: row.get(1)?,
                    decided_by: row.get(2)?,
                    decided_at_ms: row.get(3)?,
                    skip_reason: row.get(4)?,
                })
            },
        )
        .optional()
        .map_err(db_error)?;

    Ok(Some(RunView {
        run_id,
        thread_id: thread_id.to_string(),
        parent_conversation_id,
        parent_title,
        created_at_ms,
        plan_decision,
        workers,
    }))
}
