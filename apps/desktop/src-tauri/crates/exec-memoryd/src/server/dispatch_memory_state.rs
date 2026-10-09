//! Memory state commands kept separate from the core query dispatcher.

use std::sync::Arc;

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::{Actor, MemoryOp, MemoryResult, MemoryStatus, Via};

use crate::db::queries_memory_list::list_memories;
use crate::db::queries_memory_state::set_checked_operation;
use crate::db::DbHandle;

pub(super) async fn dispatch_memory_state_op(
    db: &Arc<DbHandle>,
    op: MemoryOp,
) -> Result<MemoryResult, MemoryProtocolError> {
    match op {
        MemoryOp::ResolveMemoryConflict {
            operation_id,
            resolution_token,
            read_ref,
        } => {
            db.with_write(move |conn| {
                crate::db::write_resolution::keep_current(
                    conn,
                    &operation_id,
                    &resolution_token,
                    &read_ref,
                )
            })
            .await?;
            Ok(MemoryResult::Ack)
        }
        MemoryOp::ArchiveMemory {
            memory_id,
            read_ref,
            operation_id,
        } => {
            let memory = db
                .with_write(move |conn| {
                    set_checked_operation(
                        conn,
                        &memory_id,
                        read_ref.as_ref(),
                        MemoryStatus::Archived,
                        &Actor::user(),
                        Via::Ui,
                        operation_id.as_deref(),
                    )
                })
                .await?;
            Ok(MemoryResult::ArchiveMemory(memory))
        }
        MemoryOp::RestoreMemory {
            memory_id,
            read_ref,
            operation_id,
        } => {
            let memory = db
                .with_write(move |conn| {
                    set_checked_operation(
                        conn,
                        &memory_id,
                        read_ref.as_ref(),
                        MemoryStatus::Active,
                        &Actor::user(),
                        Via::Ui,
                        operation_id.as_deref(),
                    )
                })
                .await?;
            Ok(MemoryResult::RestoreMemory(memory))
        }
        MemoryOp::ListMemories {
            status,
            query,
            project_id,
            limit,
            cursor,
        } => {
            let page = db
                .with_read(move |conn| {
                    list_memories(
                        conn,
                        status,
                        query.as_deref(),
                        project_id.as_deref(),
                        limit.unwrap_or(50),
                        cursor.as_deref(),
                    )
                })
                .await?;
            Ok(MemoryResult::ListMemories(page))
        }
        _ => Err(MemoryProtocolError::InvalidRequest(
            "Invalid memory state operation".into(),
        )),
    }
}
