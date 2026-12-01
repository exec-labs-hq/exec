//! Unary dispatch for local agent memory operations.

use exec_domain::reliability::ServiceError;
use exec_memory_protocol::*;
use serde_json::json;

use super::memory_args::*;
use super::support::{decode, to_json, unsupported};
use crate::dispatch::RequestContext;
use crate::services::Services;

const OPS: &[&str] = &[
    "memory_overview",
    "memory_search",
    "memory_project_list",
    "memory_get",
    "memory_create",
    "memory_update",
    "memory_archive",
    "memory_restore",
    "memory_conflict_resolve",
    "memory_list",
    "memory_settings_get",
    "memory_settings_update",
    "memory_processing_status",
    "memory_processing_retry",
    "memory_chat_processing",
    "memory_trajectory_process",
    "memory_trajectory_skip",
    "memory_feedback",
    "memory_candidate_list",
    "memory_candidate_get",
    "memory_candidate_update",
    "memory_candidate_approve",
    "memory_candidate_dismiss",
    "memory_trajectory_list",
    "memory_trajectory_get",
    "memory_source_list",
    "memory_source_configure",
    "memory_source_refresh",
    "memory_source_data_delete",
    "memory_source_mcp_configure",
    "memory_sync_start",
    "memory_sync_cancel",
    "memory_sync_status",
    "memory_import_start",
    "memory_import_cancel",
    "memory_import_status",
    "memory_reindex_start",
];

pub(super) fn supports(name: &str) -> bool {
    OPS.contains(&name)
}

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    super::oss::ensure_memory_op_allowed(&services.oss_memory_gate, name)?;
    let mgr = services.memory.manager();
    let rt = &services.runtime;

    if name == "memory_create" {
        return super::memory_create::dispatch_create(services, context, mgr, rt, payload);
    }

    let payload =
        super::memory_scope::canonical_payload(services, &context.principal.user_id, payload)?;
    if name.starts_with("memory_candidate_") {
        return super::memory_candidates::dispatch_candidate(mgr, rt, name, payload);
    }
    if name.starts_with("memory_source_")
        || name.starts_with("memory_sync_")
        || name.starts_with("memory_import_")
        || name == "memory_reindex_start"
    {
        return super::memory_sources::dispatch_source_sync(
            mgr,
            rt,
            &services.oss_memory_gate,
            name,
            payload,
        );
    }

    match name {
        "memory_conflict_resolve" => {
            let args: ResolutionArgs = decode(payload)?;
            match rt.block_on(mgr.query(MemoryOp::ResolveMemoryConflict {
                operation_id: args.operation_id,
                resolution_token: args.resolution_token,
                read_ref: args.read_ref,
            }))? {
                MemoryResult::Ack => to_json(&json!({ "resolved": true })),
                _ => Err(ServiceError::internal()),
            }
        }
        "memory_overview" => match rt.block_on(mgr.query(MemoryOp::Overview))? {
            MemoryResult::Overview(o) => to_json(&o),
            _ => Err(ServiceError::internal()),
        },
        "memory_search" => {
            let a: SearchArgs = decode(payload)?;
            let op = MemoryOp::Search {
                query: a.query.unwrap_or_default(),
                task: a.task,
                project_id: a.project_id,
                labels: a.labels.unwrap_or_default(),
                status: a.status,
                include_global: a.include_global.unwrap_or(true),
                limit: a.limit.map(|limit| limit.clamp(1, 20)),
                checkout: None,
            };
            match rt.block_on(mgr.query(op))? {
                MemoryResult::Search(p) => to_json(&p),
                _ => Err(ServiceError::internal()),
            }
        }
        "memory_project_list" => match rt.block_on(mgr.query(MemoryOp::ListProjects))? {
            MemoryResult::Projects(projects) => super::memory_scope::project_options(
                services,
                &context.principal.user_id,
                &projects,
            ),
            _ => Err(ServiceError::internal()),
        },
        "memory_get" => {
            let a: IdArg = decode(payload)?;
            match rt.block_on(mgr.query(MemoryOp::GetMemory {
                memory_id: a.memory_id,
                project_id: a.project_id,
                checkout: None,
            }))? {
                MemoryResult::GetMemory(d) => to_json(&d),
                _ => Err(ServiceError::internal()),
            }
        }
        "memory_update" => {
            let a: PatchArgs = decode(payload)?;
            let (memory_id, draft, read_ref, operation_id) = a.into_draft();
            let op = MemoryOp::UpdateMemory {
                memory_id,
                draft,
                read_ref,
                operation_id,
            };
            match rt.block_on(mgr.query(op))? {
                MemoryResult::UpdateMemory(r) => to_json(&r),
                _ => Err(ServiceError::internal()),
            }
        }
        "memory_archive" => {
            let a: ArchiveArgs = decode(payload)?;
            match rt.block_on(mgr.query(MemoryOp::ArchiveMemory {
                memory_id: a.memory_id,
                read_ref: a.read_ref,
                operation_id: a.operation_id,
            }))? {
                MemoryResult::ArchiveMemory(memory) => to_json(&memory),
                _ => Err(ServiceError::internal()),
            }
        }
        "memory_restore" => {
            let a: ArchiveArgs = decode(payload)?;
            match rt.block_on(mgr.query(MemoryOp::RestoreMemory {
                memory_id: a.memory_id,
                read_ref: a.read_ref,
                operation_id: a.operation_id,
            }))? {
                MemoryResult::RestoreMemory(memory) => to_json(&memory),
                _ => Err(ServiceError::internal()),
            }
        }
        "memory_list" => {
            let a: ListArgs = decode(payload)?;
            let op = MemoryOp::ListMemories {
                status: a.status,
                query: a.query,
                project_id: a.project_id,
                limit: a.limit.map(|limit| limit.clamp(1, 100)),
                cursor: a.cursor,
            };
            match rt.block_on(mgr.query(op))? {
                MemoryResult::ListMemories(page) => to_json(&page),
                _ => Err(ServiceError::internal()),
            }
        }
        "memory_feedback" => {
            let a: FeedbackArgs = decode(payload)?;
            let op = MemoryOp::SubmitFeedback {
                memory_id: a.memory_id,
                rating: a.rating,
                note: a.note,
            };
            rt.block_on(mgr.query(op))?;
            to_json(&json!({ "recorded": true }))
        }
        "memory_settings_get" => match rt.block_on(mgr.query(MemoryOp::GetMemorySettings))? {
            MemoryResult::MemorySettings(settings) => to_json(&settings),
            _ => Err(ServiceError::internal()),
        },
        "memory_settings_update" => {
            let a: SettingsPatchArgs = decode(payload)?;
            match rt.block_on(mgr.query(MemoryOp::UpdateMemorySettings { patch: a.patch }))? {
                MemoryResult::MemorySettings(settings) => to_json(&settings),
                _ => Err(ServiceError::internal()),
            }
        }
        "memory_processing_status" => {
            let args: ProcessingStatusArgs = decode(payload)?;
            match rt.block_on(mgr.query(MemoryOp::GetProcessingStatus {
                project_id: args.project_id,
            }))? {
                MemoryResult::ProcessingStatus(status) => to_json(&status),
                _ => Err(ServiceError::internal()),
            }
        }
        "memory_processing_retry" => {
            let args: ProcessingJobArgs = decode(payload)?;
            match rt.block_on(mgr.query(MemoryOp::RetryIndexJob {
                job_id: args.job_id,
            }))? {
                MemoryResult::Ack => to_json(&json!({ "accepted": true })),
                _ => Err(ServiceError::internal()),
            }
        }
        "memory_chat_processing" => {
            let args: ChatProcessingArgs = decode(payload)?;
            match rt.block_on(mgr.query(MemoryOp::GetChatProcessing {
                trajectory_ids: args.trajectory_ids,
            }))? {
                MemoryResult::ChatProcessing(chats) => to_json(&chats),
                _ => Err(ServiceError::internal()),
            }
        }
        "memory_trajectory_process" => {
            let args: TrajectoryIdArg = decode(payload)?;
            match rt.block_on(mgr.query(MemoryOp::ProcessChat {
                trajectory_id: args.trajectory_id,
            }))? {
                MemoryResult::ChatProcessing(chats) => to_json(&chats.first()),
                _ => Err(ServiceError::internal()),
            }
        }
        "memory_trajectory_skip" => {
            let args: TrajectoryIdArg = decode(payload)?;
            match rt.block_on(mgr.query(MemoryOp::SkipChat {
                trajectory_id: args.trajectory_id,
            }))? {
                MemoryResult::ChatProcessing(chats) => to_json(&chats.first()),
                _ => Err(ServiceError::internal()),
            }
        }
        "memory_trajectory_list" => {
            let a: TrajectoryListArgs = decode(payload)?;
            let op = MemoryOp::ListTrajectories {
                project_id: a.project_id,
                harness_id: a.harness_id,
                outcome: a.outcome,
                query: a.query,
                limit: a.limit,
                cursor: a.cursor,
            };
            match rt.block_on(mgr.query(op))? {
                MemoryResult::ListTrajectories(p) => to_json(&p),
                _ => Err(ServiceError::internal()),
            }
        }
        "memory_trajectory_get" => {
            let a: TrajectoryEventsArgs = decode(payload)?;
            let op = MemoryOp::GetTrajectory {
                trajectory_id: a.trajectory_id,
                limit: a.limit,
                cursor: a.cursor,
            };
            match rt.block_on(mgr.query(op))? {
                MemoryResult::GetTrajectory(d) => to_json(&d),
                _ => Err(ServiceError::internal()),
            }
        }
        other => Err(unsupported(other)),
    }
}
