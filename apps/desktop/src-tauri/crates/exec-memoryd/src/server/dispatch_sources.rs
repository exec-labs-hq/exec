//! Source and sync operation dispatch for exec-memoryd.

use std::sync::Arc;

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::requests::MemoryOp;
use exec_memory_protocol::responses::*;
use exec_memory_protocol::types::*;

use crate::db::queries_source::*;
use crate::db::DbHandle;
use crate::queue::store::*;

fn user_home() -> std::path::PathBuf {
    std::env::var_os("HOME")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| std::path::PathBuf::from("/"))
}

/// Adds the read-only memory-tools probe outside the database transaction.
fn with_mcp_tools(mut source: SourceDescriptor, home: &std::path::Path) -> SourceDescriptor {
    if source.capabilities.can_configure_mcp {
        source.mcp_tools = exec_agent_sources::adapter_for(&source.harness_id)
            .and_then(|adapter| adapter.mcp_tools_status(home));
    }
    source
}

pub async fn dispatch_source_op(
    db: &Arc<DbHandle>,
    op: MemoryOp,
) -> Result<MemoryResult, MemoryProtocolError> {
    match op {
        MemoryOp::ListSources => {
            let home = user_home();
            let sources = db
                .with_read(list_sources)
                .await?
                .into_iter()
                .map(|source| with_mcp_tools(source, &home))
                .collect();
            Ok(MemoryResult::ListSources(sources))
        }
        MemoryOp::ConfigureSource {
            source_id,
            enabled,
            content_level,
        } => {
            let s = db
                .with_write(move |conn| configure_source(conn, &source_id, enabled, content_level))
                .await?;
            Ok(MemoryResult::ConfigureSource(with_mcp_tools(
                s,
                &user_home(),
            )))
        }
        MemoryOp::RefreshSource { source_id } => {
            let sid = source_id.clone();
            let s = db
                .with_write(move |conn| {
                    enqueue_reconcile(conn, &sid, "manual_refresh", 20)?;
                    get_source_by_id(conn, &sid)
                })
                .await?;
            Ok(MemoryResult::RefreshSource(with_mcp_tools(s, &user_home())))
        }
        MemoryOp::DeleteSourceData { source_id } => {
            db.with_write(move |conn| delete_source_data(conn, &source_id))
                .await?;
            Ok(MemoryResult::DeleteSourceData)
        }
        MemoryOp::ConfigureSourceMcp { source_id } => {
            let sid = source_id.clone();
            let s = db
                .with_read(move |conn| get_source_by_id(conn, &sid))
                .await?;
            if !s.capabilities.can_configure_mcp {
                return Ok(MemoryResult::ConfigureSourceMcp(
                    SourceMcpConfigResult::Unsupported {
                        source_id,
                        reason: "MCP configuration is not supported for this source".into(),
                    },
                ));
            }
            let user_home = user_home();
            let adapter = exec_agent_sources::all_adapters()
                .into_iter()
                .find(|a| a.harness_id() == s.harness_id);
            let res = match adapter {
                Some(a) => {
                    a.configure_mcp(&user_home)
                        .unwrap_or_else(|e| SourceMcpConfigResult::Failed {
                            source_id: source_id.clone(),
                            error: e.to_string(),
                        })
                }
                None => SourceMcpConfigResult::Unsupported {
                    source_id: source_id.clone(),
                    reason: format!("No adapter found for harness {}", s.harness_id),
                },
            };
            Ok(MemoryResult::ConfigureSourceMcp(res))
        }
        MemoryOp::StartSync { source_id } => {
            let status = db
                .with_write(move |conn| {
                    match source_id {
                        Some(ref sid) => {
                            enqueue_reconcile(conn, sid, "manual_sync_now", 20)?;
                        }
                        None => {
                            enqueue_all_sources(conn, "manual_sync_all_now", 20)?;
                        }
                    }
                    get_aggregate_sync_status(conn)
                })
                .await?;
            Ok(MemoryResult::StartSync(status))
        }
        MemoryOp::CancelSync { source_id } => {
            db.cancellation().cancel_source(source_id.as_deref());
            let status = db
                .with_write(move |conn| {
                    cancel_jobs(conn, source_id.as_deref())?;
                    get_aggregate_sync_status(conn)
                })
                .await?;
            Ok(MemoryResult::CancelSync(status))
        }
        MemoryOp::GetSyncStatus => {
            let status = db.with_read(get_aggregate_sync_status).await?;
            Ok(MemoryResult::GetSyncStatus(status))
        }
        MemoryOp::StartImport { source_id } => {
            let sid = source_id.clone();
            let _ = db
                .with_write(move |conn| enqueue_reconcile(conn, &sid, "manual_import", 20))
                .await?;
            Ok(MemoryResult::StartImport(ImportStatus {
                source_id,
                phase: "queued".into(),
                completed_units: Some(0),
                total_units: None,
                is_terminal: false,
                error: None,
            }))
        }
        MemoryOp::CancelImport { source_id } => {
            let sid = source_id.clone();
            db.cancellation().cancel_source(Some(&sid));
            let _ = db
                .with_write(move |conn| cancel_jobs(conn, Some(&sid)))
                .await?;
            Ok(MemoryResult::CancelImport(ImportStatus {
                source_id,
                phase: "cancelled".into(),
                completed_units: None,
                total_units: None,
                is_terminal: true,
                error: None,
            }))
        }
        MemoryOp::GetImportStatus { source_id } => {
            let sid = source_id.clone();
            let status = db.with_read(get_aggregate_sync_status).await?;
            let src_state = status.sources.into_iter().find(|s| s.source_id == sid);
            let (phase, is_term, err, comp, tot) = match src_state {
                Some(s) => match s.status {
                    SyncJobStatus::Complete => (
                        "complete".into(),
                        true,
                        None,
                        s.completed_units,
                        s.total_units,
                    ),
                    SyncJobStatus::Failed => (
                        "failed".into(),
                        true,
                        s.diagnostic_code,
                        s.completed_units,
                        s.total_units,
                    ),
                    SyncJobStatus::Cancelled => (
                        "cancelled".into(),
                        true,
                        None,
                        s.completed_units,
                        s.total_units,
                    ),
                    SyncJobStatus::Running => (
                        "running".into(),
                        false,
                        None,
                        s.completed_units,
                        s.total_units,
                    ),
                    SyncJobStatus::Leased => (
                        "leased".into(),
                        false,
                        None,
                        s.completed_units,
                        s.total_units,
                    ),
                    SyncJobStatus::RetryWait => (
                        "retry_wait".into(),
                        false,
                        s.diagnostic_code,
                        s.completed_units,
                        s.total_units,
                    ),
                    _ => (
                        "queued".into(),
                        false,
                        None,
                        s.completed_units,
                        s.total_units,
                    ),
                },
                None => ("idle".into(), true, None, None, None),
            };
            Ok(MemoryResult::GetImportStatus(ImportStatus {
                source_id,
                phase,
                completed_units: comp,
                total_units: tot,
                is_terminal: is_term,
                error: err,
            }))
        }
        _ => Err(MemoryProtocolError::InvalidRequest(
            "Unsupported source operation".into(),
        )),
    }
}
