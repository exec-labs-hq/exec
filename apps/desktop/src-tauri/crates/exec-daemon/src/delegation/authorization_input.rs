//! Shared strict parsers for delegated operation payloads.

use exec_domain::reliability::ServiceError;

use super::denied;

pub(super) fn optional_entry_ids(
    value: &serde_json::Value,
    key: &str,
) -> Result<Vec<String>, ServiceError> {
    let Some(raw) = value.get(key) else {
        return Ok(Vec::new());
    };
    let Some(entries) = raw.as_array() else {
        return Err(denied());
    };
    if entries.len() > 100 {
        return Err(denied());
    }
    let mut ids = std::collections::BTreeSet::new();
    for entry in entries {
        let Some(entry_id) = entry.as_str() else {
            return Err(denied());
        };
        if uuid::Uuid::parse_str(entry_id).is_err() || !ids.insert(entry_id) {
            return Err(denied());
        }
    }
    Ok(ids.into_iter().map(str::to_owned).collect())
}
