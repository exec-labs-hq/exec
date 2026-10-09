//! Typed protocol errors for exec-memoryd.

use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Error, Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "code", content = "message", rename_all = "snake_case")]
pub enum MemoryProtocolError {
    #[error("Invalid request: {0}")]
    InvalidRequest(String),

    #[error("Unsupported operation: {0}")]
    UnsupportedOperation(String),

    #[error("Incompatible protocol version: {0}")]
    IncompatibleVersion(String),

    #[error("Unauthorized: {0}")]
    Unauthorized(String),

    #[error("Memory changed: {0}")]
    Conflict(String),

    #[error("Not found: {0}")]
    NotFound(String),

    #[error("Storage quota exceeded: {0}")]
    StorageQuotaExceeded(String),

    #[error("Service unavailable: {0}")]
    ServiceUnavailable(String),

    #[error("Internal service error: {0}")]
    Internal(String),

    #[error("Protocol frame too large: {0}")]
    FrameTooLarge(String),

    #[error("Request timed out: {0}")]
    Timeout(String),
}

impl MemoryProtocolError {
    pub fn is_recoverable(&self) -> bool {
        matches!(
            self,
            Self::ServiceUnavailable(_) | Self::Timeout(_) | Self::StorageQuotaExceeded(_)
        )
    }
}
