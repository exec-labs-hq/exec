//! Memory state commands kept separate from the core query dispatcher.

use std::sync::Arc;

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::{Actor, MemoryOp, MemoryResult, Via};

use crate::db::queries_memory_list::list_memories;
use crate::db::queries_memory_state::{archive_memory, restore_memory};
use crate::db::DbHandle;

pub(super) async fn dispatch_memory_state_op(
    db: &Arc<DbHandle>,
    op: MemoryOp,
) -> Result<MemoryResult, MemoryProtocolError> {
    match op {
        MemoryOp::ArchiveMemory { memory_id } => {
            let memory = db
                .with_write(move |conn| archive_memory(conn, &memory_id, &Actor::user(), Via::Ui))
                .await?;
            Ok(MemoryResult::ArchiveMemory(memory))
        }
        MemoryOp::RestoreMemory { memory_id } => {
            let memory = db
                .with_write(move |conn| restore_memory(conn, &memory_id, &Actor::user(), Via::Ui))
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
