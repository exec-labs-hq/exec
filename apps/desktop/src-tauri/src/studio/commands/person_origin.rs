use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};

use crate::studio::host::errors;

pub(super) fn person_origin(
    actor: &str,
    client_id: &str,
    origin: &Value,
) -> Result<Value, ServiceError> {
    let map = origin.as_object().ok_or_else(errors::invalid)?;
    if map
        .keys()
        .any(|key| !matches!(key.as_str(), "actor" | "label" | "clientId"))
    {
        return Err(errors::invalid());
    }
    let hint = map
        .get("actor")
        .and_then(Value::as_str)
        .ok_or_else(errors::invalid)?;
    if hint.chars().count() > 256
        || hint
            .strip_prefix("person:")
            .is_none_or(|suffix| suffix.is_empty())
    {
        return Err(errors::invalid());
    }
    let label = map
        .get("label")
        .and_then(Value::as_str)
        .filter(|label| !label.is_empty() && label.chars().count() <= 256)
        .ok_or_else(errors::invalid)?;
    if map
        .get("clientId")
        .is_some_and(|value| value.as_str() != Some(client_id))
    {
        return Err(errors::invalid());
    }
    Ok(json!({"actor": actor, "label": label}))
}

#[cfg(test)]
mod tests;
