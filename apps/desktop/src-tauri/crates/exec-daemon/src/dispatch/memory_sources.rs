//! Dispatch for memory source, sync, and import operations.

use exec_domain::reliability::ServiceError;
use exec_memory_protocol::*;
use serde_json::json;

use super::memory_args::*;
use super::support::{decode, to_json, unsupported};
use crate::memory::{MemoryManager, OssMemoryGate};

pub(super) fn dispatch_source_sync(
    mgr: &MemoryManager,
    rt: &tokio::runtime::Handle,
    gate: &OssMemoryGate,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    super::oss::ensure_memory_op_allowed(gate, name)?;
    match name {
        "memory_source_list" => match rt.block_on(mgr.query(MemoryOp::ListSources))? {
            MemoryResult::ListSources(s) => to_json(&s),
            _ => Err(ServiceError::internal()),
        },
        "memory_source_configure" => {
            let a: ConnectSourceArgs = decode(payload)?;
            let op = MemoryOp::ConfigureSource {
                source_id: a.source_id,
                enabled: a.enabled,
                content_level: a.content_level,
            };
            match rt.block_on(mgr.query(op))? {
                MemoryResult::ConfigureSource(s) => to_json(&s),
                _ => Err(ServiceError::internal()),
            }
        }
        "memory_source_refresh" => {
            let a: SourceIdArg = decode(payload)?;
            let op = MemoryOp::RefreshSource {
                source_id: a.source_id,
            };
            match rt.block_on(mgr.query(op))? {
                MemoryResult::RefreshSource(s) => to_json(&s),
                _ => Err(ServiceError::internal()),
            }
        }
        "memory_source_data_delete" => {
            let a: SourceIdArg = decode(payload)?;
            rt.block_on(mgr.query(MemoryOp::DeleteSourceData {
                source_id: a.source_id,
            }))?;
            to_json(&json!({ "purged": true }))
        }
        "memory_source_mcp_configure" => {
            let a: SourceIdArg = decode(payload)?;
            let op = MemoryOp::ConfigureSourceMcp {
                source_id: a.source_id,
            };
            match rt.block_on(mgr.query(op))? {
                MemoryResult::ConfigureSourceMcp(s) => to_json(&s),
                _ => Err(ServiceError::internal()),
            }
        }
        "memory_sync_start" => {
            let a: SyncArgs = decode(payload).unwrap_or_default();
            let op = MemoryOp::StartSync {
                source_id: a.source_id,
            };
            match rt.block_on(mgr.query(op))? {
                MemoryResult::StartSync(s) => to_json(&s),
                _ => Err(ServiceError::internal()),
            }
        }
        "memory_sync_cancel" => {
            let a: SyncArgs = decode(payload).unwrap_or_default();
            let op = MemoryOp::CancelSync {
                source_id: a.source_id,
            };
            match rt.block_on(mgr.query(op))? {
                MemoryResult::CancelSync(s) => to_json(&s),
                _ => Err(ServiceError::internal()),
            }
        }
        "memory_sync_status" => match rt.block_on(mgr.query(MemoryOp::GetSyncStatus))? {
            MemoryResult::GetSyncStatus(s) => to_json(&s),
            _ => Err(ServiceError::internal()),
        },
        "memory_import_start" => {
            let a: SourceIdArg = decode(payload)?;
            let op = MemoryOp::StartImport {
                source_id: a.source_id,
            };
            match rt.block_on(mgr.query(op))? {
                MemoryResult::StartImport(s) => to_json(&s),
                _ => Err(ServiceError::internal()),
            }
        }
        "memory_import_cancel" => {
            let a: SourceIdArg = decode(payload)?;
            let op = MemoryOp::CancelImport {
                source_id: a.source_id,
            };
            match rt.block_on(mgr.query(op))? {
                MemoryResult::CancelImport(s) => to_json(&s),
                _ => Err(ServiceError::internal()),
            }
        }
        "memory_import_status" => {
            let a: SourceIdArg = decode(payload)?;
            let op = MemoryOp::GetImportStatus {
                source_id: a.source_id,
            };
            match rt.block_on(mgr.query(op))? {
                MemoryResult::GetImportStatus(s) => to_json(&s),
                _ => Err(ServiceError::internal()),
            }
        }
        "memory_reindex_start" => {
            rt.block_on(mgr.query(MemoryOp::StartReindex))?;
            to_json(&json!({ "reindexing": true }))
        }
        other => Err(unsupported(other)),
    }
}
