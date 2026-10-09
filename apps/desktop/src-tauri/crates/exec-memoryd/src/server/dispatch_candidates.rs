//! Candidate operation dispatch for exec-memoryd.

use std::sync::Arc;

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::requests::MemoryOp;
use exec_memory_protocol::responses::*;

use crate::db::queries_candidate::*;
use crate::db::queries_candidate_list::list_candidate_page_for_project;
use crate::db::queries_evidence::{list_evidence, EvidenceOwner};
use crate::db::DbHandle;

pub async fn dispatch_candidate_op(
    db: &Arc<DbHandle>,
    op: MemoryOp,
) -> Result<MemoryResult, MemoryProtocolError> {
    match op {
        MemoryOp::ListCandidates {
            status,
            project_id,
            limit,
            cursor,
        } => {
            let lim = limit.unwrap_or(20);
            let page = db
                .with_read(move |conn| {
                    list_candidate_page_for_project(
                        conn,
                        status,
                        project_id.as_deref(),
                        lim,
                        cursor.as_deref(),
                    )
                })
                .await?;
            Ok(MemoryResult::ListCandidates(page))
        }
        MemoryOp::GetCandidate { candidate_id } => {
            let (candidate, evidence) = db
                .with_read(move |conn| {
                    let candidate = get_candidate(conn, &candidate_id)?;
                    let evidence = list_evidence(conn, EvidenceOwner::Candidate(&candidate.id))?;
                    Ok((candidate, evidence))
                })
                .await?;
            Ok(MemoryResult::GetCandidate(CandidateDetail {
                candidate,
                evidence,
            }))
        }
        MemoryOp::UpdateCandidate {
            candidate_id,
            title,
            body,
            scope_kind,
            scope_id,
        } => {
            let cand = db
                .with_write(move |conn| {
                    update_candidate(
                        conn,
                        &candidate_id,
                        &title,
                        &body,
                        scope_kind,
                        scope_id.as_deref(),
                    )
                })
                .await?;
            Ok(MemoryResult::UpdateCandidate(cand))
        }
        MemoryOp::ApproveCandidate {
            candidate_id,
            title,
            body,
            scope_kind,
            scope_id,
            relation,
            target_memory_id,
            read_ref,
            operation_id,
        } => {
            let mem = db
                .with_write(move |conn| {
                    approve_candidate(
                        conn,
                        &candidate_id,
                        CandidateApproval {
                            read_ref: read_ref.as_ref(),
                            operation_id: operation_id.as_deref(),
                            title: title.as_deref(),
                            body: body.as_deref(),
                            scope_kind,
                            scope_id: scope_id.as_deref(),
                            relation,
                            target_memory_id: target_memory_id.as_deref(),
                        },
                    )
                })
                .await?;
            Ok(MemoryResult::ApproveCandidate(mem))
        }
        MemoryOp::DismissCandidate { candidate_id } => {
            db.with_write(move |conn| dismiss_candidate(conn, &candidate_id))
                .await?;
            Ok(MemoryResult::DismissCandidate)
        }
        _ => Err(MemoryProtocolError::InvalidRequest(
            "Unsupported candidate operation".into(),
        )),
    }
}
