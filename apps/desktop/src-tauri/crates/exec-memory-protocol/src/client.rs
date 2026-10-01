//! Unix domain socket client for talking to exec-memoryd.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tokio::net::UnixStream;
use tokio::time::timeout;

use crate::errors::MemoryProtocolError;
use crate::frames::{read_frame, write_frame};
use crate::limits::DEFAULT_REQUEST_DEADLINE_MS;
use crate::requests::{MemoryOp, MemoryRequest};
use crate::responses::{MemoryResponse, MemoryResult};
use crate::version::MEMORY_PROTOCOL_VERSION;

static NEXT_REQ_ID: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Debug)]
pub struct MemoryClient {
    socket_path: PathBuf,
}

impl MemoryClient {
    pub fn new(socket_path: impl Into<PathBuf>) -> Self {
        Self {
            socket_path: socket_path.into(),
        }
    }

    pub fn socket_path(&self) -> &Path {
        &self.socket_path
    }

    /// Executes one operation against exec-memoryd using a dedicated connection.
    pub async fn execute(&self, op: MemoryOp) -> Result<MemoryResult, MemoryProtocolError> {
        self.execute_with_timeout(op, Duration::from_millis(DEFAULT_REQUEST_DEADLINE_MS))
            .await
    }

    /// Executes one operation with an explicit timeout.
    pub async fn execute_with_timeout(
        &self,
        op: MemoryOp,
        deadline: Duration,
    ) -> Result<MemoryResult, MemoryProtocolError> {
        timeout(deadline, async {
            let mut stream = UnixStream::connect(&self.socket_path)
                .await
                .map_err(|err| MemoryProtocolError::ServiceUnavailable(err.to_string()))?;
            let req_id = format!("req-{}", NEXT_REQ_ID.fetch_add(1, Ordering::Relaxed));
            let request = MemoryRequest {
                version: MEMORY_PROTOCOL_VERSION,
                request_id: req_id.clone(),
                deadline_ms: deadline.as_millis() as u64,
                op,
            };
            let req_bytes = serde_json::to_vec(&request)
                .map_err(|err| MemoryProtocolError::InvalidRequest(err.to_string()))?;
            write_frame(&mut stream, &req_bytes).await?;
            let resp_bytes = read_frame(&mut stream).await?;
            let response: MemoryResponse = serde_json::from_slice(&resp_bytes).map_err(|err| {
                MemoryProtocolError::Internal(format!("Failed to parse response: {err}"))
            })?;
            if response.request_id != req_id {
                return Err(MemoryProtocolError::Internal("Request ID mismatch".into()));
            }
            response.result
        })
        .await
        .map_err(|_| MemoryProtocolError::Timeout("Memory request timed out".into()))?
    }
}
