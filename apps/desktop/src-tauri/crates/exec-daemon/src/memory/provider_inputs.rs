//! Strict argument readers for agent-facing memory tools.

use exec_mcp_protocol::tool::{ErrorCode, ToolError};
use exec_memory_protocol::{AgentDecision, DecisionAction};

pub(super) fn optional_string(
    args: &serde_json::Value,
    key: &str,
) -> Result<Option<String>, ToolError> {
    match args.get(key) {
        None | Some(serde_json::Value::Null) => Ok(None),
        Some(value) => value.as_str().map(str::to_string).map(Some).ok_or_else(|| {
            ToolError::new(
                ErrorCode::InvalidArguments,
                format!("'{key}' must be a string"),
            )
        }),
    }
}

pub(super) fn string_list(args: &serde_json::Value, key: &str) -> Result<Vec<String>, ToolError> {
    let Some(values) = args.get(key).and_then(|value| value.as_array()) else {
        return Err(ToolError::new(
            ErrorCode::InvalidArguments,
            format!("Missing '{key}' list"),
        ));
    };
    values
        .iter()
        .map(|value| {
            value.as_str().map(str::to_string).ok_or_else(|| {
                ToolError::new(
                    ErrorCode::InvalidArguments,
                    format!("Every '{key}' item must be a string"),
                )
            })
        })
        .collect()
}

pub(super) fn optional_string_list(
    args: &serde_json::Value,
    key: &str,
) -> Result<Vec<String>, ToolError> {
    if args.get(key).is_none() {
        return Ok(vec![]);
    }
    string_list(args, key)
}

pub(super) fn parse_decision(args: &serde_json::Value) -> Result<Option<AgentDecision>, ToolError> {
    let Some(value) = args.get("decision") else {
        return Ok(None);
    };
    let Some(object) = value.as_object() else {
        return Err(ToolError::new(
            ErrorCode::InvalidArguments,
            "'decision' must be an object",
        ));
    };
    let action = match object.get("action").and_then(|value| value.as_str()) {
        Some("skip") => DecisionAction::Skip,
        Some("append") => DecisionAction::Append,
        Some("replace") => DecisionAction::Replace,
        Some("new") => DecisionAction::New,
        _ => {
            return Err(ToolError::new(
                ErrorCode::InvalidArguments,
                "'decision.action' must be skip, append, replace or new",
            ))
        }
    };
    let target_id = match object.get("target_id") {
        None | Some(serde_json::Value::Null) => None,
        Some(value) => Some(value.as_str().map(str::to_string).ok_or_else(|| {
            ToolError::new(
                ErrorCode::InvalidArguments,
                "'decision.target_id' must be a string",
            )
        })?),
    };
    Ok(Some(AgentDecision { action, target_id }))
}
