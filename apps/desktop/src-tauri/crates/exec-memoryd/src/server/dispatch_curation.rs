//! Curation-driver and Processing-view operation dispatch.

use std::sync::Arc;

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::requests::MemoryOp;
use exec_memory_protocol::responses::MemoryResult;
use exec_memory_protocol::MAX_CHAT_PROCESSING_IDS;

use crate::curation::{
    curation_next, curation_report, heartbeat, mark_completed, process_chat, retry_index_job,
    skip_chat, CurationGates,
};
use crate::db::queries_processing::{get_processing_status, has_runnable_curation_work};
use crate::db::DbHandle;
use crate::processing;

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
        MemoryOp::GetChatProcessing { trajectory_ids } => {
            let ids = bounded_ids(trajectory_ids)?;
            let now = chrono::Utc::now().timestamp();
            let chats = db
                .with_read(move |conn| processing::for_ids(conn, &ids, now))
                .await?;
            Ok(MemoryResult::ChatProcessing(chats))
        }
        MemoryOp::ProcessChat { trajectory_id } => {
            let chat = db
                .with_write(move |conn| process_chat(conn, &gates, &trajectory_id))
                .await?;
            Ok(MemoryResult::ChatProcessing(vec![chat]))
        }
        MemoryOp::SkipChat { trajectory_id } => {
            let chat = db
                .with_write(move |conn| skip_chat(conn, &trajectory_id))
                .await?;
            Ok(MemoryResult::ChatProcessing(vec![chat]))
        }
        MemoryOp::RetryIndexJob { job_id } => {
            db.with_write(move |conn| retry_index_job(conn, &job_id))
                .await?;
            Ok(MemoryResult::Ack)
        }
        _ => Err(MemoryProtocolError::InvalidRequest(
            "Unsupported curation operation".into(),
        )),
    }
}

/// Removes repeats and refuses a request larger than any screen asks for.
fn bounded_ids(ids: Vec<String>) -> Result<Vec<String>, MemoryProtocolError> {
    let mut seen = std::collections::HashSet::new();
    let unique: Vec<String> = ids
        .into_iter()
        .filter(|id| seen.insert(id.clone()))
        .collect();
    if unique.len() > MAX_CHAT_PROCESSING_IDS {
        return Err(MemoryProtocolError::InvalidRequest(format!(
            "Ask about at most {MAX_CHAT_PROCESSING_IDS} chats at a time"
        )));
    }
    Ok(unique)
}
