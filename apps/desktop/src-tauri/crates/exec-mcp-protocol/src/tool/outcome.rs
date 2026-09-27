use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::ToolError;

/// An image returned beside a tool's value, such as a screenshot.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ToolImage {
    /// `image/jpeg` or `image/png`.
    pub mime_type: String,
    /// The image bytes, base64-encoded.
    pub data: String,
}

impl ToolImage {
    /// Whether an agent can display this image: a supported type and
    /// non-empty, well-formed base64.
    pub(super) fn is_well_formed(&self) -> bool {
        matches!(self.mime_type.as_str(), "image/jpeg" | "image/png")
            && !self.data.is_empty()
            && self.data.len().is_multiple_of(4)
            && self
                .data
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'/' | b'='))
    }
}

/// What a successful call returns.
#[derive(Clone, Debug, PartialEq)]
pub struct ToolOutput {
    pub value: Value,
    pub image: Option<ToolImage>,
}

impl From<Value> for ToolOutput {
    fn from(value: Value) -> Self {
        Self { value, image: None }
    }
}

/// A tool call's result.
pub type ToolOutcome = Result<ToolOutput, ToolError>;

/// `ToolOutcome` as it crosses a wire between processes.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum WireOutcome {
    Ok {
        value: Value,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        image: Option<ToolImage>,
    },
    Error {
        error: ToolError,
    },
}

impl From<ToolOutcome> for WireOutcome {
    fn from(outcome: ToolOutcome) -> Self {
        match outcome {
            Ok(ToolOutput { value, image }) => Self::Ok { value, image },
            Err(error) => Self::Error { error },
        }
    }
}

impl From<WireOutcome> for ToolOutcome {
    fn from(outcome: WireOutcome) -> Self {
        match outcome {
            WireOutcome::Ok { value, image } => Ok(ToolOutput { value, image }),
            WireOutcome::Error { error } => Err(error),
        }
    }
}
