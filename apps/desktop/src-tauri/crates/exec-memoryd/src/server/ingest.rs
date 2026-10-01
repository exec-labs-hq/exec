//! Ingestion Unix socket server for memory-ingest.sock.

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::net::UnixListener;
use tokio::sync::Semaphore;
use tokio::time::timeout;

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::frames::{read_frame, write_frame};
use exec_memory_protocol::limits::{DEFAULT_REQUEST_DEADLINE_MS, MAX_BATCH_EVENTS};
use exec_memory_protocol::requests::{MemoryOp, MemoryRequest};
use exec_memory_protocol::responses::{MemoryResponse, MemoryResult};
use exec_memory_protocol::{is_compatible, MEMORY_PROTOCOL_VERSION};

use crate::db::DbHandle;
use crate::ingest::envelope::IngestEventEnvelope;
use crate::ingest::pipeline::ingest_single_event;
use crate::shutdown::ShutdownSignal;

const MAX_INGEST_CONNECTIONS: usize = 32;
const SOCKET_IO_TIMEOUT: Duration = Duration::from_secs(5);

pub async fn run_ingest_server(
    socket_path: &Path,
    db: Arc<DbHandle>,
    home_dir: Option<String>,
    mut shutdown: ShutdownSignal,
) -> Result<(), MemoryProtocolError> {
    if socket_path.exists() {
        let _ = fs::remove_file(socket_path);
    }

    if let Some(parent) = socket_path.parent() {
        fs::create_dir_all(parent).map_err(|e| {
            MemoryProtocolError::Internal(format!("Socket dir creation error: {e}"))
        })?;
    }

    let listener = UnixListener::bind(socket_path)
        .map_err(|e| MemoryProtocolError::Internal(format!("Failed to bind ingest socket: {e}")))?;

    let _ = fs::set_permissions(socket_path, fs::Permissions::from_mode(0o600));
    let connection_slots = Arc::new(Semaphore::new(MAX_INGEST_CONNECTIONS));

    loop {
        tokio::select! {
            _ = shutdown.recv() => {
                break;
            }
            accepted = listener.accept() => {
                match accepted {
                    Ok((stream, _)) => {
                        let Ok(slot) = connection_slots.clone().try_acquire_owned() else {
                            // A hook can spool and retry; idle peers cannot grow the task set.
                            continue;
                        };
                        let db_clone = db.clone();
                        let home_clone = home_dir.clone();
                        tokio::spawn(async move {
                            let _slot = slot;
                            let (mut reader, mut writer) = stream.into_split();
                            while let Ok(Ok(frame)) = timeout(SOCKET_IO_TIMEOUT, read_frame(&mut reader)).await {
                                let req: MemoryRequest = match serde_json::from_slice(&frame) {
                                    Ok(r) => r,
                                    Err(_) => break,
                                };

                                let received_at = Instant::now();
                                let result = if !is_compatible(req.version) {
                                    Err(MemoryProtocolError::IncompatibleVersion(format!(
                                        "Expected memory protocol version {MEMORY_PROTOCOL_VERSION}, received {}",
                                        req.version,
                                    )))
                                } else if req.deadline_ms == 0 {
                                    Err(MemoryProtocolError::InvalidRequest(
                                        "Memory request deadline must be positive".into(),
                                    ))
                                } else {
                                    // The deadline is the caller's wait limit, counted
                                    // from receipt. See `MemoryRequest::deadline_ms`.
                                    let wait = Duration::from_millis(
                                        req.deadline_ms.min(DEFAULT_REQUEST_DEADLINE_MS),
                                    );
                                    handle_ingest_req_before(
                                        &db_clone,
                                        home_clone.as_deref(),
                                        req.op,
                                        received_at + wait,
                                    )
                                    .await
                                };
                                let resp = MemoryResponse {
                                    request_id: req.request_id,
                                    result,
                                };

                                if let Ok(bytes) = serde_json::to_vec(&resp) {
                                    if !matches!(timeout(SOCKET_IO_TIMEOUT, write_frame(&mut writer, &bytes)).await, Ok(Ok(()))) {
                                        break;
                                    }
                                }
                            }
                        });
                    }
                    Err(e) => {
                        eprintln!("[exec-memoryd] Ingest accept error: {e}");
                    }
                }
            }
        }
    }

    if socket_path.exists() {
        let _ = fs::remove_file(socket_path);
    }
    Ok(())
}

/// Ingest a batch with no caller deadline.
pub async fn handle_ingest_req(
    db: &Arc<DbHandle>,
    home_dir: Option<&str>,
    op: MemoryOp,
) -> Result<MemoryResult, MemoryProtocolError> {
    // Far enough away that it never expires, and small enough not to overflow.
    let no_deadline = Instant::now() + Duration::from_secs(60 * 60 * 24 * 365);
    handle_ingest_req_before(db, home_dir, op, no_deadline).await
}

/// Ingest a batch for a caller that waits until `deadline`.
///
/// The batch is written in one transaction. If the deadline has passed before
/// that transaction begins, nothing is written and the answer is `Timeout`.
/// Otherwise the transaction completes and its real outcome is returned, even
/// after the deadline: the caller may have spooled the events meanwhile, and
/// the later replay is harmless because ingest deduplicates by `logical_key`.
pub async fn handle_ingest_req_before(
    db: &Arc<DbHandle>,
    home_dir: Option<&str>,
    op: MemoryOp,
    deadline: Instant,
) -> Result<MemoryResult, MemoryProtocolError> {
    match op {
        MemoryOp::SubmitBatch {
            harness_id,
            native_session_id,
            project_id,
            events,
        } => {
            if events.len() > MAX_BATCH_EVENTS {
                return Err(MemoryProtocolError::InvalidRequest(format!(
                    "Memory ingest batch exceeds {MAX_BATCH_EVENTS} events"
                )));
            }
            let home = home_dir.map(String::from);
            let proj_id = project_id.as_deref().map(|project_id| {
                crate::scope::resolve_memory_scope(project_id)
                    .unwrap_or_else(|| project_id.to_string())
            });
            let project_display_name =
                crate::projects::display_name_from_workspace(project_id.as_deref());

            let (accepted, deduplicated) = db
                .with_write_before(deadline, move |conn| {
                    let mut acc = 0;
                    let mut ded = 0;
                    if let Some(project_id) = proj_id.as_deref() {
                        crate::projects::upsert_project(conn, project_id, &project_display_name)?;
                    }

                    for ev in events {
                        let envelope = IngestEventEnvelope {
                            harness_id: harness_id.clone(),
                            native_session_id: native_session_id.clone(),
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
                            project_id: proj_id.clone(),
                            outcome: ev.outcome,
                        };

                        match ingest_single_event(conn, &envelope, home.as_deref(), "user")? {
                            Some(_) => acc += 1,
                            None => ded += 1,
                        }
                    }

                    Ok((acc, ded))
                })
                .await?;

            Ok(MemoryResult::SubmitBatch {
                accepted,
                deduplicated,
            })
        }
        _ => Err(MemoryProtocolError::InvalidRequest(
            "Only SubmitBatch is valid on ingest socket".into(),
        )),
    }
}
