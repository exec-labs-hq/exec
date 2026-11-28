//! Host `generation.begin` payload builders from validated `Parsed` and `Resolved` inputs.

use serde_json::{json, Value};

use super::super::catalog::Resolved;
use super::Parsed;

pub(in crate::studio) fn host_request(
    request: &Value,
    parsed: &Parsed,
    resolved: &Resolved,
) -> Value {
    let refs = parsed.wire.refs.clone().unwrap_or_default();
    let mode = parsed.wire.mode.clone().unwrap_or_else(|| "create".into());
    let host_count = if parsed.wire.media_kind() == "transcribe" {
        1
    } else {
        parsed.count
    };
    let mut host = json!({
        "count": host_count,
        "model": resolved.model,
        "params": resolved.params,
        "refs": refs,
        "mode": mode,
    });
    if parsed.wire.asset_only {
        host["assetOnly"] = json!(true);
    }
    if let Some(kind) = &parsed.wire.kind {
        host["kind"] = json!(kind);
    }
    if !parsed.wire.prompt.is_empty() {
        host["prompt"] = json!(parsed.wire.prompt);
    }
    if let Some(text) = &parsed.wire.text {
        host["text"] = json!(text);
    }
    for key in ["target", "near", "group", "at", "place"] {
        if let Some(value) = request.get(key) {
            host[key] = value.clone();
        }
    }
    for key in ["node", "clip", "language", "to_captions"] {
        if let Some(value) = request.get(key) {
            host[key] = value.clone();
        }
    }
    host
}

pub(in crate::studio) fn begin_args(
    id: &str,
    retry_of: Option<&str>,
    host_request: Option<Value>,
    actor: String,
    identity: &Value,
) -> Value {
    let mut begin = json!({"generationId":id,"actor":actor});
    if let Some(object) = begin.as_object_mut() {
        if let Some(failed) = retry_of {
            object.insert("retryOf".into(), json!(failed));
        }
        if let Some(request) = host_request {
            object.insert("request".into(), request);
        }
        if let Some(identity) = identity.as_object() {
            object.extend(identity.clone());
        }
    }
    begin
}
