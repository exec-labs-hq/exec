//! Explicit resolution of interrupted writes using a fresh all-target snapshot.
use crate::MemoryScopeKind;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MemoryRecoveryConflict {
    pub operation_id: String,
    /// Absent when any affected file or checkout cannot be checked safely.
    pub resolution_token: Option<String>,
    pub targets: Vec<MemoryRecoveryTarget>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MemoryRecoveryTarget {
    pub scope_kind: MemoryScopeKind,
    pub scope_id: Option<String>,
    pub title: String,
    pub current_body: Option<String>,
    pub intended_body: Option<String>,
    pub remove: bool,
    pub preview_truncated: bool,
}
