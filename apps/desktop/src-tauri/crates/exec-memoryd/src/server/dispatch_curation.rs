//! Curation-driver and Processing-view operation dispatch.

use std::sync::Arc;

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::requests::MemoryOp;
use exec_memory_protocol::responses::MemoryResult;
use rusqlite::OptionalExtension;

use crate::curation::{
    curation_next, curation_report, dismiss_job, heartbeat, mark_completed, retry_processing,
    CurationGates,
};
use crate::db::queries_processing::{get_processing_status, has_runnable_curation_work};
use crate::db::DbHandle;
use crate::queue::job::enqueue_curation;
use crate::queue::lifecycle::prune_curation_terminal_jobs;

pub async fn dispatch_curation_op(
    db: &Arc<DbHandle>,
    gates: Arc<CurationGates>,
    op: MemoryOp,
) -> Result<MemoryResult, MemoryProtocolError> {
    match op {
        MemoryOp::CurationNext { judge_model } => {
            let step = db
                .with_write(move |conn| curation_next(conn, &gates, judge_model.as_deref()))
                .await?;
            Ok(MemoryResult::CurationStep(step))
        }
        MemoryOp::HasCurationWork => {
            let available = db.with_read(has_runnable_curation_work).await?;
            Ok(MemoryResult::CurationWorkAvailable(available))
        }
        MemoryOp::CurationReport {
            job_id,
            stage,
            report_token,
            result,
        } => {
            db.with_write(move |conn| {
                curation_report(conn, &gates, &job_id, stage, &report_token, result)
            })
            .await?;
            Ok(MemoryResult::Ack)
        }
        MemoryOp::CurationHeartbeat { job_id } => {
            db.with_write(move |conn| {
                heartbeat(conn, &job_id)?;
                Ok(())
            })
            .await?;
            Ok(MemoryResult::Ack)
        }
        MemoryOp::MarkCompleted {
            harness_id,
            native_session_id,
            project_id,
            at_ms,
        } => {
            db.with_write(move |conn| {
                mark_completed(
                    conn,
                    &harness_id,
                    native_session_id.as_deref(),
                    project_id.as_deref(),
                    at_ms,
                )?;
                Ok(())
            })
            .await?;
            Ok(MemoryResult::Ack)
        }
        MemoryOp::GetProcessingStatus { project_id } => {
            let status = db
                .with_read(move |conn| get_processing_status(conn, project_id.as_deref()))
                .await?;
            Ok(MemoryResult::ProcessingStatus(status))
        }
        MemoryOp::ProcessChat { trajectory_id } => {
            db.with_write(move |conn| {
                let exists: Option<String> = conn
                    .query_row(
                        "SELECT id FROM trajectories WHERE id = ?1",
                        [&trajectory_id],
                        |row| row.get(0),
                    )
                    .optional()
                    .map_err(internal)?;
                let Some(id) = exists else {
                    return Err(MemoryProtocolError::NotFound("Chat not found".into()));
                };
                enqueue_curation(conn, &id, i64::MAX)?;
                Ok(())
            })
            .await?;
            Ok(MemoryResult::Ack)
        }
        MemoryOp::RetryProcessing { job_id } => {
            db.with_write(move |conn| {
                retry_processing(conn, &gates, job_id.as_deref())?;
                Ok(())
            })
            .await?;
            Ok(MemoryResult::Ack)
        }
        MemoryOp::DismissJob { job_id } => {
            db.with_write(move |conn| {
                dismiss_job(conn, &job_id)?;
                prune_curation_terminal_jobs(conn, 100)?;
                Ok(())
            })
            .await?;
            Ok(MemoryResult::Ack)
        }
        _ => Err(MemoryProtocolError::InvalidRequest(
            "Unsupported curation operation".into(),
        )),
    }
}

fn internal(error: impl ToString) -> MemoryProtocolError {
    MemoryProtocolError::Internal(error.to_string())
}
