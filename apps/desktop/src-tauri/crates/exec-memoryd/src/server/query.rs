//! Unix socket query listener for memory.sock.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Semaphore;
use tokio::time::timeout;

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::frames::{read_frame, write_frame};
use exec_memory_protocol::requests::MemoryRequest;
use exec_memory_protocol::responses::MemoryResponse;
use exec_memory_protocol::{is_compatible, MEMORY_PROTOCOL_VERSION};

use super::dispatch::dispatch_op_with_runtime_gates;
use crate::curation::CurationGates;
use crate::db::DbHandle;
use crate::health::HealthTracker;
use crate::judge::gates::Gates;
use crate::shutdown::ShutdownSignal;

const MAX_REQUEST_DEADLINE_MS: u64 = 10_000;
const MAX_QUERY_CONNECTIONS: usize = 32;
const SOCKET_IO_TIMEOUT: Duration = Duration::from_secs(5);

pub async fn run_query_server(
    socket_path: &Path,
    db: Arc<DbHandle>,
    health: Arc<HealthTracker>,
    shutdown: ShutdownSignal,
) -> Result<(), MemoryProtocolError> {
    run_query_server_with_gates(
        socket_path,
        db,
        health,
        Arc::new(Gates::default()),
        shutdown,
    )
    .await
}

pub async fn run_query_server_with_gates(
    socket_path: &Path,
    db: Arc<DbHandle>,
    health: Arc<HealthTracker>,
    gates: Arc<Gates>,
    shutdown: ShutdownSignal,
) -> Result<(), MemoryProtocolError> {
    run_query_server_with_runtime_gates(
        socket_path,
        db,
        health,
        gates,
        Arc::new(CurationGates::default()),
        shutdown,
    )
    .await
}

pub async fn run_query_server_with_runtime_gates(
    socket_path: &Path,
    db: Arc<DbHandle>,
    health: Arc<HealthTracker>,
    gates: Arc<Gates>,
    curation_gates: Arc<CurationGates>,
    mut shutdown: ShutdownSignal,
) -> Result<(), MemoryProtocolError> {
    let (listener, _socket_lease) = crate::socket_ownership::bind(socket_path).await?;
    let connection_slots = Arc::new(Semaphore::new(MAX_QUERY_CONNECTIONS));

    loop {
        tokio::select! {
            _ = shutdown.recv() => {
                break;
            }
            accepted = listener.accept() => {
                match accepted {
                    Ok((stream, _)) => {
                        let Ok(slot) = connection_slots.clone().try_acquire_owned() else {
                            // A full query socket must not grow the task set.
                            continue;
                        };
                        let db_clone = db.clone();
                        let health_clone = health.clone();
                        let gates_clone = gates.clone();
                        let curation_gates_clone = curation_gates.clone();
                        let mut conn_shutdown = shutdown.subscribe();
                        tokio::spawn(async move {
                            let _slot = slot;
                            let (mut reader, mut writer) = stream.into_split();
                            loop {
                                let frame = tokio::select! {
                                    _ = conn_shutdown.recv() => break,
                                    read = timeout(SOCKET_IO_TIMEOUT, read_frame(&mut reader)) => match read {
                                        Ok(Ok(frame)) => frame,
                                        _ => break,
                                    },
                                };
                                let req: MemoryRequest = match serde_json::from_slice(&frame) {
                                    Ok(r) => r,
                                    Err(_e) => {
                                        tracing::warn!(target: "exec-memoryd", kind = "serialize_failed", "failed to serialize memory response");
                                        break;
                                    }
                                };

                                let MemoryRequest {
                                    version,
                                    request_id,
                                    deadline_ms,
                                    op,
                                } = req;
                                let result = if !is_compatible(version) {
                                    Err(MemoryProtocolError::IncompatibleVersion(format!(
                                        "Expected memory protocol version {MEMORY_PROTOCOL_VERSION}, received {version}",
                                    )))
                                } else if deadline_ms == 0 {
                                    Err(MemoryProtocolError::InvalidRequest(
                                        "Memory request deadline must be positive".into(),
                                    ))
                                } else {
                                    timeout(
                                        Duration::from_millis(deadline_ms.min(MAX_REQUEST_DEADLINE_MS)),
                                        dispatch_op_with_runtime_gates(
                                            &db_clone,
                                            &health_clone,
                                            op,
                                            gates_clone.clone(),
                                            curation_gates_clone.clone(),
                                        ),
                                    )
                                    .await
                                    .unwrap_or_else(|_| {
                                        Err(MemoryProtocolError::Timeout(
                                            // The caller's wait limit (see
                                            // `MemoryRequest::deadline_ms`): a write
                                            // already started may still commit.
                                            "Memory request deadline exceeded; the operation may still complete".into(),
                                        ))
                                    })
                                };
                                let resp = MemoryResponse {
                                    request_id,
                                    result,
                                };

                                if let Some(bytes) = super::response::frame(resp) {
                                    if !matches!(timeout(SOCKET_IO_TIMEOUT, write_frame(&mut writer, &bytes)).await, Ok(Ok(()))) {
                                        break;
                                    }
                                } else {
                                    break;
                                }
                            }
                        });
                    }
                    Err(e) => {
                        tracing::warn!(target: "exec-memoryd", kind = ?e.kind(), "query accept failed");
                    }
                }
            }
        }
    }

    Ok(())
}
