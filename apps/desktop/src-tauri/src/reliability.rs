//! Stable, user-safe reliability contract for Tauri and local-service seams.
//!
//! Keep private causes in bounded diagnostics. Values serialized from this
//! module may be rendered directly by the desktop UI and therefore must never
//! contain raw stderr, provider bodies, secrets, or command lines.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TerminalState {
    Succeeded,
    Failed,
    Cancelled,
    TimedOut,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SuggestedActionKind {
    Retry,
    RestartService,
    OpenSettings,
    RevealPath,
    OpenExternal,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SuggestedAction {
    pub kind: SuggestedActionKind,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceError {
    pub code: String,
    pub message: String,
    pub retryable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub operation_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub suggested_action: Option<Box<SuggestedAction>>,
}

impl ServiceError {
    pub fn new(code: impl Into<String>, message: impl Into<String>, retryable: bool) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            retryable,
            request_id: None,
            operation_id: None,
            suggested_action: None,
        }
    }

    pub fn internal() -> Self {
        Self::new("internal", "The request could not be completed.", false)
    }

    pub fn with_request_id(mut self, request_id: impl Into<String>) -> Self {
        self.request_id = Some(request_id.into());
        self
    }

    pub fn with_operation_id(mut self, operation_id: impl Into<String>) -> Self {
        self.operation_id = Some(operation_id.into());
        self
    }

    pub fn with_action(mut self, kind: SuggestedActionKind, label: impl Into<String>) -> Self {
        self.suggested_action = Some(Box::new(SuggestedAction {
            kind,
            label: label.into(),
        }));
        self
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn terminal_states_use_contract_spelling() {
        assert_eq!(
            serde_json::to_string(&TerminalState::TimedOut).unwrap(),
            "\"timed_out\""
        );
    }

    #[test]
    fn service_error_uses_camel_case_and_omits_absent_metadata() {
        let value = serde_json::to_value(
            ServiceError::new("unavailable", "Local service is unavailable.", true)
                .with_request_id("request-1")
                .with_action(SuggestedActionKind::RestartService, "Restart Exec"),
        )
        .unwrap();
        assert_eq!(value["requestId"], "request-1");
        assert_eq!(value["suggestedAction"]["kind"], "restart_service");
        assert!(value.get("operationId").is_none());
    }

    #[test]
    fn internal_error_has_safe_copy() {
        let error = ServiceError::internal().with_operation_id("operation-1");
        assert_eq!(error.code, "internal");
        assert!(!error.retryable);
        assert_eq!(error.operation_id.as_deref(), Some("operation-1"));
    }
}
