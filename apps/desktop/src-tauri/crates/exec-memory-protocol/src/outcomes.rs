//! What happened to a `memory_remember` call, and the shapes around it.

use serde::{Deserialize, Serialize};

use crate::types::{MemoryRecord, MemoryStatus};

/// The result of a write through the intake pipeline. Domain results are
/// outcomes, not errors.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum RememberOutcome {
    Archived {
        memory: MemoryRecord,
    },
    Restored {
        memory: MemoryRecord,
    },
    Skipped,
    Conflict {
        reason: String,
    },
    Created {
        memory: MemoryRecord,
    },
    Extended {
        memory: MemoryRecord,
        added_lines: Vec<String>,
    },
    Confirmed {
        memory_id: String,
    },
    Replaced {
        new_memory: MemoryRecord,
        old_memory_id: String,
    },
    BlockedArchived {
        memory_id: String,
        archived_at: i64,
    },
    NeedsDecision {
        similar: Vec<SimilarMemory>,
    },
    Refused {
        reason: RefusedReason,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "reason", content = "detail", rename_all = "snake_case")]
pub enum RefusedReason {
    Sensitive,
    InvalidForm(String),
    SessionCap,
    Unavailable,
    NoProject,
    IncompleteCatalog,
    RecoveryConflict,
    UnsupportedFilesystem,
    ResourceLimit,
}

/// A compact card for a memory that may already say the same thing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SimilarMemory {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub read_ref: Option<crate::NoteReadRef>,
    pub id: String,
    pub title: String,
    pub first_lines: Vec<String>,
    pub labels: Vec<String>,
    pub status: MemoryStatus,
    pub archived_at: Option<i64>,
}

/// The calling agent's answer when the pipeline returns `NeedsDecision`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentDecision {
    pub action: DecisionAction,
    pub target_id: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DecisionAction {
    Skip,
    Append,
    Replace,
    New,
    Archive,
    Restore,
}
