//! Unconfirmed personal startup teardown uses the existing durable Stop cleanup.
use rusqlite::{params, Connection, OptionalExtension};

use super::operations::{any_pending_target, insert_operation, pending_operation_for_target};
use super::records::OperationInsert;
use super::{StopOperationCause, StopScope, StopTarget};
use crate::store::db_error;
use crate::store::orchestration::attempt_settle::fail_unquiesced_in_transaction;

pub(in crate::store::orchestration) fn initial_cleanup_target(
    db: &Connection,
    worker: &str,
    generation: i64,
    conversation: &str,
    run: &str,
    user: &str,
) -> Result<Option<StopTarget>, String> {
    db.query_row(
        "SELECT attempt.may_have_mutated FROM orchestration_workers worker
         JOIN runs run ON run.id=worker.run_id AND run.user_id=?5
         JOIN threads thread ON thread.id=run.thread_id AND thread.user_id=run.user_id
         JOIN conversations parent ON parent.id=run.parent_conversation_id
           AND parent.user_id=run.user_id AND parent.thread_id=run.thread_id
         JOIN orchestration_worker_attempts attempt ON attempt.worker_id=worker.id
           AND attempt.generation=worker.current_generation
         JOIN conversations child ON child.id=attempt.child_conversation_id
           AND child.user_id=run.user_id AND child.thread_id=run.thread_id
         WHERE worker.id=?1 AND worker.current_generation=?2 AND child.id=?3 AND run.id=?4
           AND worker.parent_worker_id IS NOT NULL AND attempt.state='running'
           AND attempt.interface_mode='managed' AND child.state<>'closed'
           AND child.deleted_at IS NULL AND child.archived_at IS NULL
           AND parent.purpose='personal' AND parent.deleted_at IS NULL AND parent.archived_at IS NULL
           AND thread.kind='task' AND thread.repository_id IS NULL AND thread.branch=''
           AND thread.loop_id IS NULL AND run.trigger='chat' AND run.repository_id IS NULL AND run.loop_id IS NULL",
        params![worker,generation,conversation,run,user],
        |row| Ok(StopTarget { worker_id: worker.into(), generation, may_have_mutated: row.get(0)? }),
    ).optional().map_err(db_error)
}

pub(in crate::store::orchestration) fn retain_initial_cleanup(
    db: &Connection,
    run: &str,
    target: StopTarget,
    now_ms: i64,
) -> Result<bool, String> {
    if pending_operation_for_target(db, run, &target.worker_id, target.generation)?.is_some() {
        return Err("A stop already owns this worker's cleanup.".into());
    }
    let (scope, targets) = capture_cleanup(db, run, &target)?;
    if !fail_unquiesced_in_transaction(db, &target.worker_id, target.generation, now_ms)? {
        return Err("The worker changed before its cleanup was recorded.".into());
    }
    // A coordinator settlement may have just created a Branch operation.
    // Add its captured process to that same uncommitted plan, preserving all
    // descendant targets and the one pending operation per coordinator fence.
    if let Some(operation) =
        pending_operation_for_target(db, run, &target.worker_id, target.generation)?
    {
        db.execute(
            "INSERT INTO orchestration_stop_operation_targets(operation_id,worker_id,generation,may_have_mutated)
             VALUES(?1,?2,?3,?4)",
            params![operation, target.worker_id, target.generation, target.may_have_mutated],
        ).map_err(db_error)?;
        db.execute("UPDATE orchestration_stop_operations SET target_count=target_count+1 WHERE operation_id=?1", [&operation]).map_err(db_error)?;
        return Ok(true);
    }
    insert_operation(
        db,
        &OperationInsert {
            run_id: run,
            target_worker_id: &target.worker_id,
            target_generation: target.generation,
            scope,
            cause: StopOperationCause::CoordinatorTerminal,
            targets: &targets,
            now_ms,
        },
    )?;
    Ok(true)
}

/// Snapshot before settlement. An existing descendant Stop owns only its exact
/// targets; it must not prevent cleanup of the other processes in this branch.
fn capture_cleanup(
    db: &Connection,
    run: &str,
    target: &StopTarget,
) -> Result<(StopScope, Vec<StopTarget>), String> {
    let branch: bool = db
        .query_row(
            "SELECT role='orchestrator' FROM orchestration_workers WHERE id=?1 AND run_id=?2",
            params![target.worker_id, run],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    if !branch {
        return Ok((StopScope::Worker, vec![target.clone()]));
    }
    // UNION handles a corrupt cycle; the extra row detects overflow instead of
    // silently committing a partial cleanup plan. No generic tree policy changes.
    let mut statement = db.prepare(
        "WITH RECURSIVE tree(id) AS (
           SELECT id FROM orchestration_workers WHERE id=?1 AND run_id=?2
           UNION
           SELECT child.id FROM orchestration_workers child JOIN tree ON child.parent_worker_id=tree.id
             WHERE child.run_id=?2 LIMIT 1001)
         SELECT worker.id,worker.current_generation,attempt.state,COALESCE(attempt.may_have_mutated,0)
         FROM tree JOIN orchestration_workers worker ON worker.id=tree.id
         LEFT JOIN orchestration_worker_attempts attempt ON attempt.worker_id=worker.id
           AND attempt.generation=worker.current_generation",
    ).map_err(db_error)?;
    let mut rows = statement
        .query(params![target.worker_id, run])
        .map_err(db_error)?;
    let mut targets = vec![target.clone()];
    let mut seen = 0;
    while let Some(row) = rows.next().map_err(db_error)? {
        seen += 1;
        if seen > 1000 {
            return Err("This worker's cleanup tree exceeds its limit.".into());
        }
        let worker: String = row.get(0).map_err(db_error)?;
        let state: Option<String> = row.get(2).map_err(db_error)?;
        if worker == target.worker_id || !matches!(state.as_deref(), Some("admitting" | "running"))
        {
            continue;
        }
        let descendant = StopTarget {
            worker_id: worker,
            generation: row.get(1).map_err(db_error)?,
            may_have_mutated: row.get(3).map_err(db_error)?,
        };
        if !any_pending_target(db, std::slice::from_ref(&descendant))? {
            targets.push(descendant);
        }
    }
    Ok((StopScope::Branch, targets))
}
