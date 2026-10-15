//! The begin request (contracts 13.4 and 13.9): the strict wire shape, exclusive exact
//! placement (`at`), the one-of `request` / `retry_of` start, and the pure Host call arguments.
//! Nothing here performs I/O.

use exec_domain::reliability::ServiceError;
use serde::Deserialize;
use serde_json::{json, Map, Number, Value};

use super::catalog::Resolved;
use crate::studio::{host::errors, validation};

/// A finite document-space point (contracts 13.9 P1).
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::studio) struct Point {
    x: Number,
    y: Number,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::studio) struct Wire {
    pub(in crate::studio) prompt: String,
    count: Option<u8>,
    pub(in crate::studio) model: Option<String>,
    pub(in crate::studio) params: Option<Map<String, Value>>,
    pub(in crate::studio) refs: Option<Vec<String>>,
    pub(in crate::studio) mode: Option<String>,
    target: Option<String>,
    near: Option<String>,
    group: Option<String>,
    at: Option<Point>,
}

/// How a generation starts: a new request, or a retry of one failed generation (never both).
pub(crate) enum Start {
    Fresh(Value),
    Retry(String),
}

/// `invalid_request` with the existing "input is invalid" copy.
pub(crate) fn invalid_request() -> ServiceError {
    ServiceError::new("invalid_request", errors::invalid().message, false)
}

impl Start {
    /// Exactly one of `request` and `retry_of`; anything else is `invalid_request`.
    pub(crate) fn from_parts(
        request: Option<Value>,
        retry_of: Option<String>,
    ) -> Result<Self, ServiceError> {
        match (request, retry_of) {
            (Some(request), None) => Ok(Self::Fresh(request)),
            (None, Some(id)) => {
                validation::id(&id).map_err(|_| invalid_request())?;
                Ok(Self::Retry(id))
            }
            _ => Err(invalid_request()),
        }
    }
}

/// A validated request, fresh or recorded, plus the failed generation it retries (if any).
pub(in crate::studio) struct Parsed {
    pub(in crate::studio) wire: Wire,
    pub(in crate::studio) count: u8,
    pub(in crate::studio) retry_of: Option<String>,
}

pub(in crate::studio) fn parse(request: &Value) -> Result<(Wire, u8), ServiceError> {
    // serde accepts a two-element array for a struct; the contract is the object `{x, y}`.
    if request.get("at").is_some_and(|at| !at.is_object()) {
        return Err(errors::invalid());
    }
    let wire: Wire = serde_json::from_value(request.clone()).map_err(|_| errors::invalid())?;
    let count = wire.count.unwrap_or(1);
    let exact = wire.at.as_ref().is_some_and(|at| {
        [&at.x, &at.y]
            .iter()
            .all(|number| number.as_f64().is_some_and(f64::is_finite))
    });
    if wire.prompt.trim().is_empty()
        || wire.prompt.chars().count() > 4000
        || !(1..=4).contains(&count)
        || wire.refs.as_ref().is_some_and(|refs| refs.len() > 4)
        || wire
            .model
            .as_ref()
            .is_some_and(|model| model.is_empty() || model.len() > 256)
        || (wire.at.is_some()
            && (!exact || wire.target.is_some() || wire.near.is_some() || wire.group.is_some()))
    {
        return Err(errors::invalid());
    }
    for id in wire.refs.iter().flatten().chain(
        [&wire.target, &wire.near, &wire.group]
            .into_iter()
            .flatten(),
    ) {
        validation::id(id)?;
    }
    Ok((wire, count))
}

/// The Host `generation.retry_source` reply `{request, total}`: the recorded request must be a
/// valid request with an explicit model, and `total` must equal its image count.
pub(in crate::studio) fn from_source(source: &Value, failed: &str) -> Result<Parsed, ServiceError> {
    let (wire, count) = parse(source.get("request").ok_or_else(errors::unavailable)?)?;
    let total = source.get("total").and_then(Value::as_u64);
    if wire.model.is_none() || total != Some(u64::from(count)) {
        return Err(errors::unavailable());
    }
    Ok(Parsed {
        wire,
        count,
        retry_of: Some(failed.to_owned()),
    })
}

/// A retry that lost the Host claim keeps the code and gets the reviewed copy.
pub(in crate::studio) fn retry_error(error: ServiceError) -> ServiceError {
    if error.code == "conflict" {
        return ServiceError::new("conflict", "This image was already retried.", false);
    }
    error
}

/// The fresh Host request: resolved model and params explicit, placement exactly as asked.
pub(in crate::studio) fn host_request(
    request: &Value,
    parsed: &Parsed,
    resolved: &Resolved,
) -> Value {
    let refs = parsed.wire.refs.clone().unwrap_or_default();
    let mode = parsed.wire.mode.clone().unwrap_or_else(|| "create".into());
    let mut host = json!({"prompt":parsed.wire.prompt,"count":parsed.count,
        "model":resolved.model,"params":resolved.params,"refs":refs,"mode":mode});
    for key in ["target", "near", "group", "at"] {
        if let Some(value) = request.get(key) {
            host[key] = value.clone();
        }
    }
    host
}

/// `generation.begin` arguments. A retry carries `retryOf` and never a `request`.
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
