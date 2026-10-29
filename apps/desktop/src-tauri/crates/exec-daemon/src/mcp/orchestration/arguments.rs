//! Strict decoding of the messaging tools' arguments, and the helpers every decoder shares.
//!
//! An unknown field is refused by name rather than ignored, so a mistyped
//! argument can never silently change what a call means. A wrong value names
//! its path, such as `items[2].task`.

use exec_domain::orchestration::message::{MessageKind, Outcome};
use exec_domain::orchestration::outgoing::Outgoing;
use exec_domain::orchestration::refusal::ServiceRefusal;
use exec_domain::orchestration::role_snapshot::sha256_hex;
use exec_domain::orchestration::service::WaitRequest;
use serde_json::{json, Map, Value};

const SEND_FIELDS: [&str; 9] = [
    "to",
    "kind",
    "text",
    "re",
    "interrupt",
    "outcome",
    "metrics",
    "artifacts",
    "key",
];
const WAIT_FIELDS: [&str; 2] = ["timeoutMs", "kinds"];

pub(super) fn bad(field: &str) -> ServiceRefusal {
    ServiceRefusal::invalid_argument(field)
}

/// The arguments as an object with no field outside `known`. `prefix` names where it sits.
pub(super) fn object<'a>(
    value: &'a Value,
    known: &[&str],
    prefix: &str,
) -> Result<&'a Map<String, Value>, ServiceRefusal> {
    let object = value.as_object().ok_or_else(|| {
        bad(if prefix.is_empty() {
            "arguments"
        } else {
            prefix
        })
    })?;
    match object.keys().find(|key| !known.contains(&key.as_str())) {
        Some(key) => Err(bad(&format!("{prefix}{key}"))),
        None => Ok(object),
    }
}

pub(super) fn optional<'a, T>(
    object: &'a Map<String, Value>,
    prefix: &str,
    field: &str,
    read: impl Fn(&'a Value) -> Option<T>,
) -> Result<Option<T>, ServiceRefusal> {
    match object.get(field) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => read(value)
            .map(Some)
            .ok_or_else(|| bad(&format!("{prefix}{field}"))),
    }
}

pub(super) fn required<'a, T>(
    object: &'a Map<String, Value>,
    prefix: &str,
    field: &str,
    read: impl Fn(&'a Value) -> Option<T>,
) -> Result<T, ServiceRefusal> {
    optional(object, prefix, field, read)?.ok_or_else(|| bad(&format!("{prefix}{field}")))
}

pub(super) fn text(value: &Value) -> Option<String> {
    value.as_str().map(str::to_string)
}

pub(super) fn texts(value: &Value) -> Option<Vec<String>> {
    value.as_array()?.iter().map(text).collect()
}

/// A send call as a message to validate. Without a key, the key is a hash of
/// the content, so an exact repeat of a call whose reply was lost is a replay.
pub(super) fn send(arguments: &Value) -> Result<Outgoing, ServiceRefusal> {
    let object = object(arguments, &SEND_FIELDS, "")?;
    let kind = required(object, "", "kind", |v| {
        v.as_str().and_then(MessageKind::parse)
    })?;
    let outcome = optional(object, "", "outcome", |v| {
        v.as_str().and_then(Outcome::parse)
    })?;
    let mut outgoing = Outgoing {
        to: required(object, "", "to", text)?,
        kind,
        text: required(object, "", "text", text)?,
        re: optional(object, "", "re", text)?,
        interrupt: optional(object, "", "interrupt", Value::as_bool)?.unwrap_or(false),
        artifacts: optional(object, "", "artifacts", texts)?.unwrap_or_default(),
        outcome,
        metrics: object.get("metrics").filter(|v| !v.is_null()).cloned(),
        key: optional(object, "", "key", text)?.unwrap_or_default(),
    };
    if outgoing.key.is_empty() {
        let content = json!([
            outgoing.to,
            outgoing.kind.as_str(),
            outgoing.text,
            outgoing.re,
            outgoing.interrupt,
            outgoing.outcome.map(Outcome::as_str),
            outgoing.metrics,
            outgoing.artifacts,
        ]);
        outgoing.key = sha256_hex(&content.to_string())[..32].to_string();
    }
    Ok(outgoing)
}

/// A call that takes no arguments, which still refuses any that are given.
pub(super) fn none(arguments: &Value) -> Result<(), ServiceRefusal> {
    object(arguments, &[], "").map(|_| ())
}

pub(super) fn wait(arguments: &Value) -> Result<WaitRequest, ServiceRefusal> {
    let object = object(arguments, &WAIT_FIELDS, "")?;
    let kinds = optional(object, "", "kinds", |v| {
        v.as_array()?
            .iter()
            .map(|k| k.as_str().and_then(MessageKind::parse))
            .collect::<Option<Vec<_>>>()
    })?;
    Ok(WaitRequest {
        timeout_ms: optional(object, "", "timeoutMs", Value::as_u64)?,
        kinds,
    })
}
