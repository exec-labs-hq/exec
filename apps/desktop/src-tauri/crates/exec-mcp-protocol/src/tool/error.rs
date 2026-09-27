use serde::{Deserialize, Serialize};

const MAX_ERROR_MESSAGE_CHARS: usize = 1024;

/// Why a tool call did not produce a result. Stable: agents and tests match on it.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    /// Exec is not running.
    ExecUnavailable,
    /// The part of Exec that owns this tool is not running (for example, the app).
    ProviderUnavailable,
    /// Too many calls are in flight.
    Busy,
    /// The call did not finish before its deadline.
    Timeout,
    Cancelled,
    NotAllowed,
    InvalidArguments,
    NotFound,
    /// The tool ran and reported a failure the agent can act on.
    ToolFailed,
    /// Anything else, including a code this build does not know.
    #[serde(other)]
    Internal,
}

impl ErrorCode {
    /// Whether the same call may succeed if simply tried again later.
    pub fn retryable(self) -> bool {
        matches!(
            self,
            Self::ExecUnavailable | Self::ProviderUnavailable | Self::Busy | Self::Timeout
        )
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct ToolError {
    pub code: ErrorCode,
    pub message: String,
}

impl ToolError {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        let message: String = message.into();
        Self {
            code,
            message: message.chars().take(MAX_ERROR_MESSAGE_CHARS).collect(),
        }
    }
}
