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
    reject_unknown(value, &["action", "target_id"])?;
    let action = match object.get("action").and_then(|value| value.as_str()) {
        Some("skip") => DecisionAction::Skip,
        Some("append") => DecisionAction::Append,
        Some("replace") => DecisionAction::Replace,
        Some("new") => DecisionAction::New,
        Some("archive") => DecisionAction::Archive,
        Some("restore") => DecisionAction::Restore,
        _ => {
            return Err(ToolError::new(
                ErrorCode::InvalidArguments,
                "'decision.action' must be skip, append, replace, new, archive or restore",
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
    if target_id
        .as_ref()
        .is_some_and(|id| id.is_empty() || id.len() > 128)
    {
        return Err(invalid("Invalid memory target id"));
    }
    Ok(Some(AgentDecision { action, target_id }))
}

pub(super) fn reject_unknown(args: &serde_json::Value, allowed: &[&str]) -> Result<(), ToolError> {
    let object = args
        .as_object()
        .ok_or_else(|| invalid("Arguments must be an object"))?;
    for key in object.keys() {
        if !allowed.contains(&key.as_str()) {
            return Err(invalid(format!("Unexpected argument '{key}'")));
        }
    }
    Ok(())
}

pub(super) fn optional_bool(args: &serde_json::Value, key: &str) -> Result<bool, ToolError> {
    match args.get(key) {
        None => Ok(false),
        Some(value) => value
            .as_bool()
            .ok_or_else(|| invalid(format!("'{key}' must be a boolean"))),
    }
}

pub(super) fn read_ref(
    args: &serde_json::Value,
) -> Result<Option<exec_memory_protocol::NoteReadRef>, ToolError> {
    let token = optional_string(args, "read_token")?;
    let hash = optional_string(args, "expected_content_hash")?;
    let revision = match args.get("expected_revision") {
        None => None,
        Some(value) => Some(
            value
                .as_u64()
                .filter(|number| *number > 0 && *number <= u32::MAX as u64)
                .ok_or_else(|| invalid("'expected_revision' must be a positive integer"))?
                as u32,
        ),
    };
    match (token, revision, hash) {
        (Some(read_token), Some(revision), Some(content_hash)) => {
            if read_token.len() > 512
                || content_hash.len() != 64
                || !content_hash.bytes().all(|byte| byte.is_ascii_hexdigit())
            {
                return Err(invalid("Invalid memory read reference"));
            }
            Ok(Some(exec_memory_protocol::NoteReadRef {
                read_token,
                revision,
                content_hash,
            }))
        }
        _ => Ok(None),
    }
}

pub(super) fn invalid(message: impl Into<String>) -> ToolError {
    ToolError::new(ErrorCode::InvalidArguments, message.into())
}
