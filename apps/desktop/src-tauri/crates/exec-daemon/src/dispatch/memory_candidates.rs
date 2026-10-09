//! Dispatch for memory candidate operations.

use exec_domain::reliability::ServiceError;
use exec_memory_protocol::*;
use serde_json::json;

use super::memory_args::*;
use super::support::{decode, to_json, unsupported};
use crate::memory::MemoryManager;

pub(super) fn dispatch_candidate(
    mgr: &MemoryManager,
    rt: &tokio::runtime::Handle,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    match name {
        "memory_candidate_list" => {
            let a: QueueArgs = decode(payload)?;
            let op = MemoryOp::ListCandidates {
                status: a.status,
                project_id: a.project_id,
                limit: a.limit,
                cursor: a.cursor,
            };
            match rt.block_on(mgr.query(op))? {
                MemoryResult::ListCandidates(c) => to_json(&c),
                _ => Err(ServiceError::internal()),
            }
        }
        "memory_candidate_get" => {
            let a: CandidateIdArg = decode(payload)?;
            let op = MemoryOp::GetCandidate {
                candidate_id: a.candidate_id,
            };
            match rt.block_on(mgr.query(op))? {
                MemoryResult::GetCandidate(c) => to_json(&c),
                _ => Err(ServiceError::internal()),
            }
        }
        "memory_candidate_update" => {
            let a: UpdateCandidateArgs = decode(payload)?;
            let op = MemoryOp::UpdateCandidate {
                candidate_id: a.candidate_id,
                title: a.title,
                body: a.body,
                scope_kind: a.scope_kind,
                scope_id: a.scope_id,
            };
            match rt.block_on(mgr.query(op))? {
                MemoryResult::UpdateCandidate(c) => to_json(&c),
                _ => Err(ServiceError::internal()),
            }
        }
        "memory_candidate_approve" => {
            let a: ApproveArgs = decode(payload)?;
            let op = MemoryOp::ApproveCandidate {
                candidate_id: a.candidate_id,
                title: a.title,
                body: a.body,
                scope_kind: a.scope_kind,
                scope_id: a.scope_id,
                relation: a.relation,
                target_memory_id: a.target_memory_id,
                read_ref: a.read_ref,
                operation_id: a.operation_id,
            };
            match rt.block_on(mgr.query(op))? {
                MemoryResult::ApproveCandidate(r) => to_json(&r),
                _ => Err(ServiceError::internal()),
            }
        }
        "memory_candidate_dismiss" => {
            let a: CandidateIdArg = decode(payload)?;
            rt.block_on(mgr.query(MemoryOp::DismissCandidate {
                candidate_id: a.candidate_id,
            }))?;
            to_json(&json!({ "dismissed": true }))
        }
        other => Err(unsupported(other)),
    }
}
