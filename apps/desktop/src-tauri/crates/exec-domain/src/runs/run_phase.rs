use serde::{Deserialize, Serialize};

/// The durable lifecycle phase of a Run.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunPhase {
    Queued,
    Preparing,
    Running,
    NeedsHuman,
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

impl RunPhase {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Preparing => "preparing",
            Self::Running => "running",
            Self::NeedsHuman => "needs_human",
            Self::Settled => "settled",
        }
    }

    pub fn parse(value: &str) -> Result<Self, String> {
        match value {
            "queued" => Ok(Self::Queued),
            "preparing" => Ok(Self::Preparing),
            "running" => Ok(Self::Running),
            "needs_human" => Ok(Self::NeedsHuman),
            "settled" => Ok(Self::Settled),
            _ => Err("invalid Run phase".to_string()),
        }
    }
}
