//! The per-memory history: who did what, and through which door.

use serde::{Deserialize, Serialize};

use crate::actor::{Actor, Via};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EventAction {
    Created,
    Extended,
    Confirmed,
    Edited,
    Replaced,
    Archived,
    Restored,
    BlockedAttempt,
    RecoveryResolved,
}

impl EventAction {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Created => "created",
            Self::Extended => "extended",
            Self::Confirmed => "confirmed",
            Self::Edited => "edited",
            Self::Replaced => "replaced",
            Self::Archived => "archived",
            Self::Restored => "restored",
            Self::BlockedAttempt => "blocked_attempt",
            Self::RecoveryResolved => "recovery_resolved",
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        Some(match text {
            "created" => Self::Created,
            "extended" => Self::Extended,
            "confirmed" => Self::Confirmed,
            "edited" => Self::Edited,
            "replaced" => Self::Replaced,
            "archived" => Self::Archived,
            "restored" => Self::Restored,
            "blocked_attempt" => Self::BlockedAttempt,
            "recovery_resolved" => Self::RecoveryResolved,
            _ => return None,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MemoryEvent {
    pub id: String,
    pub action: EventAction,
    pub actor: Actor,
    pub via: Via,
    pub detail: Option<serde_json::Value>,
    pub created_at: i64,
}
