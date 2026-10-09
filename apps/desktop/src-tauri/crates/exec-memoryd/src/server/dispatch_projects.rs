//! Project metadata operation dispatch.

use std::sync::Arc;

use exec_memory_protocol::{errors::MemoryProtocolError, MemoryOp, MemoryResult};

use crate::db::DbHandle;

pub async fn dispatch_project_op(
    db: &Arc<DbHandle>,
    op: MemoryOp,
) -> Result<MemoryResult, MemoryProtocolError> {
    match op {
        MemoryOp::ListProjects => {
            let projects = db.with_read(crate::projects::list_projects).await?;
            Ok(MemoryResult::Projects(projects))
        }
        MemoryOp::ObserveProject {
            project_id,
            display_name,
            legacy_scope_id,
            root_path,
        } => {
            db.with_write(move |conn| {
                crate::projects::observe_project(
                    conn,
                    &project_id,
                    &display_name,
                    legacy_scope_id.as_deref(),
                )?;
                if let Some(root) = root_path {
                    crate::projects::register_project_root(conn, &project_id, &root)?;
                }
                Ok(())
            })
            .await?;
            Ok(MemoryResult::Projects(Vec::new()))
        }
        _ => Err(MemoryProtocolError::InvalidRequest(
            "Unsupported project operation".into(),
        )),
    }
}
