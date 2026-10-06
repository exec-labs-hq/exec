//! Provider validation matches the published tool schemas before any Store call.
use exec_mcp_protocol::tool::{ErrorCode, ToolError};
use serde::{de::DeserializeOwned, Deserialize};
use serde_json::Value;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Status {}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct History {
    limit: Option<i64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Report {
    pub status: String,
    pub summary: String,
    pub report: Option<String>,
}

fn invalid() -> ToolError {
    ToolError::new(
        ErrorCode::InvalidArguments,
        "Use the fields described by this tool.",
    )
}

fn decode<T: DeserializeOwned>(value: &Value) -> Result<T, ToolError> {
    serde_json::from_value(value.clone()).map_err(|_| invalid())
}

pub(super) fn status(value: &Value) -> Result<(), ToolError> {
    decode::<Status>(value).map(|_| ())
}

pub(super) fn history(value: &Value) -> Result<i64, ToolError> {
    if value
        .get("limit")
        .is_some_and(|limit| limit.as_i64().is_none())
    {
        return Err(invalid());
    }
    let limit = decode::<History>(value)?
        .limit
        .unwrap_or(exec_domain::store::loops::DEFAULT_HISTORY);
    if !(1..=exec_domain::store::loops::MAX_HISTORY).contains(&limit) {
        return Err(invalid());
    }
    Ok(limit)
}

pub(super) fn report(value: &Value) -> Result<Report, ToolError> {
    if value.get("report").is_some_and(|body| !body.is_string()) {
        return Err(invalid());
    }
    decode(value)
}
