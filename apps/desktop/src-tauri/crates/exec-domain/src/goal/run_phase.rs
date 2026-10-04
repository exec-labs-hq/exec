use serde::{Deserialize, Serialize};

/// The durable lifecycle phase of a Run.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunPhase {
    Planning,
    Preparing,
    Running,
    NeedsHuman,
    Review,
    Settled,
}

/// The durable terminal outcome of a settled Run.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunOutcome {
    Succeeded,
    Failed,
    Stopped,
    TimeLimitExceeded,
}
