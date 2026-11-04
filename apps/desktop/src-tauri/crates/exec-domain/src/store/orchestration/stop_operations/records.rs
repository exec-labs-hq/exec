use rusqlite::{Connection, OptionalExtension};

use super::{StopOperation, StopOperationCause, StopScope, StopTarget};
use crate::store::db_error;

pub(super) struct OperationHeader {
    pub operation_id: String,
    pub run_id: String,
    pub target_worker_id: String,
    pub target_generation: i64,
    pub scope: String,
    pub cause: String,
    pub state: String,
    pub target_count: i64,
    pub user_id: String,
    pub thread_id: String,
}

pub(super) struct OperationInsert<'a> {
    pub run_id: &'a str,
    pub target_worker_id: &'a str,
    pub target_generation: i64,
    pub scope: StopScope,
    pub cause: StopOperationCause,
    pub targets: &'a [StopTarget],
    pub now_ms: i64,
}

pub(super) fn operation_from_connection(
    connection: &Connection,
    operation_id: &str,
) -> Result<Option<StopOperation>, String> {
    let header: Option<OperationHeader> = connection
        .query_row(
            "SELECT operation.operation_id,operation.run_id,operation.target_worker_id,
                    operation.target_generation,operation.scope,operation.cause,operation.state,
                    operation.target_count,run.user_id,run.thread_id
             FROM orchestration_stop_operations AS operation
             JOIN runs AS run ON run.id=operation.run_id
             WHERE operation.operation_id=?1",
            [operation_id],
            |row| {
                Ok(OperationHeader {
                    operation_id: row.get(0)?,
                    run_id: row.get(1)?,
                    target_worker_id: row.get(2)?,
                    target_generation: row.get(3)?,
                    scope: row.get(4)?,
                    cause: row.get(5)?,
                    state: row.get(6)?,
                    target_count: row.get(7)?,
                    user_id: row.get(8)?,
                    thread_id: row.get(9)?,
                })
            },
        )
        .optional()
        .map_err(db_error)?;
    let Some(header) = header else {
        return Ok(None);
    };
    let mut statement = connection
        .prepare(
            "SELECT worker_id,generation,may_have_mutated
             FROM orchestration_stop_operation_targets
             WHERE operation_id=?1 ORDER BY worker_id,generation",
        )
        .map_err(db_error)?;
    let targets = statement
        .query_map([&header.operation_id], |row| {
            Ok(StopTarget {
                worker_id: row.get(0)?,
                generation: row.get(1)?,
                may_have_mutated: row.get::<_, i64>(2)? != 0,
            })
        })
        .map_err(db_error)?
        .map(|row| row.map_err(db_error))
        .collect::<Result<Vec<_>, _>>()?;
    Ok(Some(StopOperation {
        operation_id: header.operation_id,
        run_id: header.run_id,
        target_worker_id: header.target_worker_id,
        target_generation: header.target_generation,
        scope: StopScope::parse(&header.scope)?,
        cause: StopOperationCause::parse(&header.cause)?,
        state: header.state,
        target_count: header.target_count,
        targets,
        user_id: header.user_id,
        thread_id: header.thread_id,
    }))
}
