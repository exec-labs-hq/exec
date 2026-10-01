//! Who did something to a memory, and through which door.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ActorKind {
    Agent,
    User,
}

/// The author of a memory change: a coding agent (with its harness id when
/// known) or the person.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Actor {
    pub kind: ActorKind,
    pub harness_id: Option<String>,
}

impl Actor {
    pub fn agent(harness_id: Option<String>) -> Self {
        Self {
            kind: ActorKind::Agent,
            harness_id,
        }
    }

    pub fn user() -> Self {
        Self {
            kind: ActorKind::User,
            harness_id: None,
        }
    }
}

/// The door a change came through.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Via {
    Mcp,
    Ui,
    ScanReview,
}
