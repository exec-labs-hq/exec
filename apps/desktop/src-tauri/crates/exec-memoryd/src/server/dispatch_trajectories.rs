//! Trajectory operation dispatch for exec-memoryd.

use std::sync::Arc;

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::requests::MemoryOp;
use exec_memory_protocol::responses::*;

use crate::db::queries_trajectory::*;
use crate::db::DbHandle;

pub async fn dispatch_trajectory_op(
    db: &Arc<DbHandle>,
    op: MemoryOp,
) -> Result<MemoryResult, MemoryProtocolError> {
    match op {
        MemoryOp::ListTrajectories {
            project_id,
            harness_id,
            outcome,
            query,
            limit,
            cursor,
        } => {
            let lim = limit.unwrap_or(20);
            let (trajectories, next_cursor) = db
                .with_read(move |conn| {
                    let filter = TrajectoryFilter {
                        project_id: project_id.as_deref(),
                        harness_id: harness_id.as_deref(),
                        outcome: outcome.as_deref(),
                        query: query.as_deref(),
                    };
                    list_trajectories(conn, &filter, lim, cursor.as_deref())
                })
                .await?;
            Ok(MemoryResult::ListTrajectories(TrajectoryPage {
                trajectories,
                next_cursor,
            }))
        }
        MemoryOp::GetTrajectory {
            trajectory_id,
            limit,
            cursor,
        } => {
            let detail = db
                .with_read(move |conn| {
                    get_trajectory_page(conn, &trajectory_id, limit, cursor.as_deref())
                })
                .await?;
            Ok(MemoryResult::GetTrajectory(detail))
        }
        _ => Err(MemoryProtocolError::InvalidRequest(
            "Unsupported trajectory operation".into(),
        )),
    }
}
