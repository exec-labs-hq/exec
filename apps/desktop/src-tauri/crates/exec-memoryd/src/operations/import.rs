//! Historical session import with cancellation.

use exec_memory_protocol::errors::MemoryProtocolError;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use crate::db::DbHandle;
use crate::ingest::envelope::IngestEventEnvelope;
use crate::ingest::pipeline::ingest_single_event;

pub struct ImportJob {
    pub source_id: String,
    pub is_cancelled: Arc<AtomicBool>,
}

pub async fn run_source_import(
    db: Arc<DbHandle>,
    harness_id: &str,
    home_dir: Option<String>,
    cancelled: Arc<AtomicBool>,
) -> Result<usize, MemoryProtocolError> {
    let adapter = exec_agent_sources::adapter_for(harness_id).ok_or_else(|| {
        MemoryProtocolError::NotFound(format!("Adapter for {harness_id} not found"))
    })?;

    let home = home_dir.map(PathBuf::from).unwrap_or_else(|| {
        std::env::var("HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from("."))
    });

    let root = match adapter.detect(&home) {
        Some(r) => r,
        None => return Ok(0),
    };

    let (trajectories, _) = adapter
        .scan_incremental(&root, None)
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

    let mut total_imported = 0;

    for traj in trajectories {
        if cancelled.load(Ordering::SeqCst) {
            break;
        }

        let home_clone = home.to_string_lossy().to_string();
        let session_id = traj.native_session_id.clone();
        let hid = traj.harness_id.clone();
        let events = traj.events;

        let imported_in_session = db
            .with_write(move |conn| {
                let mut count = 0;
                for ev in events {
                    let envelope = IngestEventEnvelope {
                        harness_id: hid.clone(),
                        native_session_id: session_id.clone(),
                        logical_key: ev.logical_key,
                        event_kind: ev.event_kind,
                        sequence: ev.sequence as i64,
                        occurred_at: ev.occurred_at,
                        role: ev.role,
                        tool_name: ev.tool_name,
                        content: ev.visible_content,
                        result_summary: ev.result_summary,
                        metadata: ev.metadata_json.and_then(|s| serde_json::from_str(&s).ok()),
                        workspace_root: None,
                        project_id: None,
                        outcome: ev.outcome,
                    };

                    if ingest_single_event(conn, &envelope, Some(&home_clone), "user")?.is_some() {
                        count += 1;
                    }
                }
                Ok(count)
            })
            .await?;

        total_imported += imported_in_session;
    }

    Ok(total_imported)
}
