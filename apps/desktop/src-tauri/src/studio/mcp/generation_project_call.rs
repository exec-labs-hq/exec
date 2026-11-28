//! Normalize asset-only video generation before acquiring or spending against a project.
use exec_domain::reliability::ServiceError;
use serde_json::{json, Map, Value};

use super::generation_audio_call::audio_request;
use crate::studio::host::errors;

pub(super) fn project_request_from(args: &Map<String, Value>) -> Result<Value, ServiceError> {
    let request_id = args
        .get("request_id")
        .and_then(Value::as_str)
        .filter(|value| valid_request_id(value))
        .ok_or_else(errors::invalid)?;

    // These fields are never legal on this call, even if a native caller bypasses MCP discovery.
    if [
        "at", "count", "group", "mode", "near", "place", "refs", "target",
    ]
    .iter()
    .any(|key| args.contains_key(*key))
    {
        return Err(errors::invalid());
    }

    let mut request = match args.get("kind").and_then(Value::as_str) {
        Some("image") => {
            if args
                .get("prompt")
                .and_then(Value::as_str)
                .is_none_or(|prompt| prompt.trim().is_empty())
                || args.contains_key("text")
                || args.contains_key("reference")
            {
                return Err(errors::invalid());
            }
            let mut image = super::request_from(args);
            image["kind"] = json!("image");
            image
        }
        Some("music" | "sfx" | "voice") => audio_request(args, false)?,
        _ => return Err(errors::invalid()),
    };
    request["assetOnly"] = json!(true);
    request["count"] = json!(1);
    request["requestId"] = json!(request_id);
    Ok(request)
}

fn valid_request_id(value: &str) -> bool {
    (1..=128).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}
