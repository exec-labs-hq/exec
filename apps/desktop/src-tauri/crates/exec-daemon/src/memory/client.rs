//! Client and connection manager for talking to exec-memoryd.

use std::path::{Path, PathBuf};
use std::time::Duration;

use exec_domain::reliability::ServiceError;
use exec_memory_protocol::{
    MemoryClient, MemoryOp, MemoryProtocolError, MemoryResult, ServiceHealth,
};

#[derive(Clone, Debug)]
pub struct MemoryManager {
    query_client: MemoryClient,
    ingest_client: MemoryClient,
}

impl MemoryManager {
    pub fn new(data_root: &Path) -> Self {
        let socket_dir = Self::resolve_socket_dir(data_root);
        let query_socket = socket_dir.join("memory.sock");
        let ingest_socket = socket_dir.join("memory-ingest.sock");
        Self {
            query_client: MemoryClient::new(query_socket),
            ingest_client: MemoryClient::new(ingest_socket),
        }
    }

    fn resolve_socket_dir(data_dir: &Path) -> PathBuf {
        let candidate = data_dir.join("memory-ingest.sock");
        if candidate.to_string_lossy().len() < 85 {
            return data_dir.to_path_buf();
        }
        let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
        for byte in data_dir.to_string_lossy().as_bytes() {
            hash ^= u64::from(*byte);
            hash = hash.wrapping_mul(0x100_0000_01b3);
        }
        PathBuf::from("/tmp").join(format!("em-{:012x}", hash & 0xffff_ffff_ffff))
    }

    pub fn query_socket(&self) -> &Path {
        self.query_client.socket_path()
    }

    pub fn ingest_socket(&self) -> &Path {
        self.ingest_client.socket_path()
    }

    pub fn query_client(&self) -> &MemoryClient {
        &self.query_client
    }

    pub fn ingest_client(&self) -> &MemoryClient {
        &self.ingest_client
    }

    /// Execute an operation on the query socket.
    pub async fn query(&self, op: MemoryOp) -> Result<MemoryResult, ServiceError> {
        self.query_client
            .execute(op)
            .await
            .map_err(map_protocol_error)
    }

    /// Execute an operation on the ingest socket.
    pub async fn ingest(&self, op: MemoryOp) -> Result<MemoryResult, ServiceError> {
        self.ingest_client
            .execute(op)
            .await
            .map_err(map_protocol_error)
    }

    /// Check if the service is alive and healthy within a default timeout.
    pub async fn check_health(&self) -> bool {
        self.check_health_timeout(Duration::from_millis(500)).await
    }

    pub async fn check_health_for_owner(&self, timeout: Duration, owner_token: String) -> bool {
        matches!(
            self.query_client
                .execute_with_timeout(MemoryOp::OwnedHealth { owner_token }, timeout)
                .await,
            Ok(MemoryResult::Health(ServiceHealth::Ready))
        )
    }

    /// Check if the service is alive and healthy within an explicit timeout.
    pub async fn check_health_timeout(&self, timeout: Duration) -> bool {
        match self
            .query_client
            .execute_with_timeout(MemoryOp::Health, timeout)
            .await
        {
            Ok(MemoryResult::Health(h)) => matches!(h, ServiceHealth::Ready),
            _ => false,
        }
    }
}

pub fn map_protocol_error(error: MemoryProtocolError) -> ServiceError {
    match error {
        MemoryProtocolError::NotFound(msg) => ServiceError::new("not_found", msg, false),
        MemoryProtocolError::Conflict(msg) => ServiceError::new("conflict", msg, false),
        MemoryProtocolError::InvalidRequest(msg) => {
            ServiceError::new("invalid_request", msg, false)
        }
        MemoryProtocolError::ServiceUnavailable(msg) => ServiceError::new("unavailable", msg, true),
        MemoryProtocolError::Timeout(msg) => ServiceError::new("timeout", msg, true),
        MemoryProtocolError::StorageQuotaExceeded(msg) => {
            ServiceError::new("storage_quota_exceeded", msg, false)
        }
        MemoryProtocolError::Unauthorized(msg) => ServiceError::new("unauthorized", msg, false),
        MemoryProtocolError::IncompatibleVersion(msg) => {
            ServiceError::new("incompatible_version", msg, false)
        }
        MemoryProtocolError::UnsupportedOperation(msg) => {
            ServiceError::new("unsupported_operation", msg, false)
        }
        MemoryProtocolError::FrameTooLarge(msg) => ServiceError::new("frame_too_large", msg, false),
        MemoryProtocolError::Internal(msg) => ServiceError::new("internal", msg, false),
    }
}
