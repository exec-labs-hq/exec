use rusqlite::{params, Connection, OptionalExtension};

use super::super::db_error;
use super::receipts::read_receipts_for_run;
use super::types::{PlanDecisionView, RunView};
use super::worker_view::{latest_activity, latest_report, worker_from_row};

/// One row per worker, joined against the ledger the worker actually writes to.
const RUN_WORKER_QUERY: &str = "
SELECT worker.id, worker.role_id, worker.role_name, worker.planner, worker.title,
       worker.mutation_capability, worker.state, worker.current_generation,
       worker.updated_at_ms,
       attempt.interface_mode, attempt.harness_id, attempt.model_id, attempt.model_effort,
       attempt.child_conversation_id, attempt.state, attempt.failure_code,
       attempt.may_have_mutated, attempt.started_at_ms, attempt.ended_at_ms,
       conversation.state, conversation.updated_at,
       lease.holder_worker_id,
       attempt.activity_state, attempt.activity_at_ms,
       attempt.terminal_slot_id,
       worker.exec_task_id
FROM orchestration_workers AS worker
JOIN orchestration_worker_attempts AS attempt
  ON attempt.worker_id = worker.id AND attempt.generation = worker.current_generation
LEFT JOIN conversations AS conversation
  ON conversation.id = attempt.child_conversation_id AND conversation.deleted_at IS NULL
LEFT JOIN worktree_write_leases AS lease
  ON lease.holder_worker_id = worker.id AND lease.holder_generation = attempt.generation
WHERE worker.run_id = ?1
ORDER BY worker.created_at_ms";

fn read_queued_workers(
    connection: &Connection,
    user_id: &str,
    thread_id: &str,
) -> Result<Vec<super::types::WorkerView>, String> {
    use super::types::{InterfaceMode, MutationCapability, WorkerLiveness, WorkerView};
    let mut stmt = connection
        .prepare(
            "SELECT queue_id, role_id, task, title, requested_agent_id, created_at_ms,
                    exec_task_id
             FROM orchestration_queued_requests
             WHERE user_id = ?1 AND thread_id = ?2
             ORDER BY created_at_ms ASC",
        )
        .map_err(db_error)?;
    let queued = stmt
        .query_map(params![user_id, thread_id], |row| {
            let queue_id: String = row.get(0)?;
            let role_id: String = row.get(1)?;
            let _task: String = row.get(2)?;
            let title: String = row.get(3)?;
            let requested_agent: Option<String> = row.get(4)?;
            let created_at_ms: i64 = row.get(5)?;
            let exec_task_id: Option<String> = row.get(6)?;
            Ok(WorkerView {
                id: format!("queued_{queue_id}"),
                role_id: role_id.clone(),
                role_name: role_id.clone(),
                planner: false,
                title,
                mutation_capability: MutationCapability::ReadOnly,
                liveness: WorkerLiveness::Queued,
                generation: 0,
                interface_mode: InterfaceMode::Terminal,
                harness_id: requested_agent
                    .unwrap_or_else(|| "terminal:curated:antigravity".to_string()),
                model_id: None,
                model_effort: None,
                conversation_id: None,
                terminal_slot_id: None,
                exec_task_id,
                last_activity: Some("Waiting in queue...".to_string()),
                latest_report: None,
                last_event_at_ms: created_at_ms,
                started_at_ms: None,
                ended_at_ms: None,
                may_have_mutated: false,
                failure_code: None,
                holds_write_lease: false,
            })
        })
        .map_err(db_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_error)?;
    Ok(queued)
}

pub fn read_run(
    connection: &Connection,
    user_id: &str,
    thread_id: &str,
    now_ms: i64,
) -> Result<Option<RunView>, String> {
    let queued = read_queued_workers(connection, user_id, thread_id)?;
    let run: Option<(String, String, i64)> = connection
        .query_row(
            "SELECT id, parent_conversation_id, created_at_ms FROM runs
             WHERE user_id = ?1 AND thread_id = ?2 AND phase <> 'settled'
               AND parent_conversation_id IS NOT NULL
             ORDER BY created_at_ms DESC LIMIT 1",
            params![user_id, thread_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(db_error)?;
    let Some((run_id, parent_conversation_id, created_at_ms)) = run else {
        if queued.is_empty() {
            return Ok(None);
        }
        let first = &queued[0];
        let (parent_conv_id, first_created): (String, i64) = connection
            .query_row(
                "SELECT parent_conversation_id, created_at_ms FROM orchestration_queued_requests
                 WHERE user_id = ?1 AND thread_id = ?2 ORDER BY created_at_ms ASC LIMIT 1",
                params![user_id, thread_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(db_error)?
            .unwrap_or_else(|| ("".to_string(), first.last_event_at_ms));
        let parent_title: String = connection
            .query_row(
                "SELECT title FROM conversations WHERE id = ?1",
                params![parent_conv_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?
            .unwrap_or_else(|| "Chat".to_string());
        return Ok(Some(RunView {
            run_id: format!("queued_{thread_id}"),
            thread_id: thread_id.to_string(),
            parent_conversation_id: parent_conv_id,
            parent_title,
            created_at_ms: first_created,
            plan_decision: None,
            workers: queued,
            receipts: Vec::new(),
            // A run that exists only as queued requests has no wake state
            // yet, so it cannot be paused.
            wakes_paused_at_ms: None,
        }));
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
        worker.latest_report = latest_report(connection, &worker.id, worker.generation)?;
    }
    workers.extend(queued);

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
    let receipts = read_receipts_for_run(connection, &run_id)?;

    let run_id_for_wakes = run_id.clone();
    Ok(Some(RunView {
        run_id,
        thread_id: thread_id.to_string(),
        parent_conversation_id,
        parent_title,
        created_at_ms,
        plan_decision,
        workers,
        receipts,
        wakes_paused_at_ms: connection
            .query_row(
                "SELECT paused_at_ms FROM orchestration_parent_wakes WHERE run_id = ?1",
                params![run_id_for_wakes],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?
            .flatten(),
    }))
}
