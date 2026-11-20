//! Strict argument validation and routing for `canvas_timeline_read` and `canvas_timeline_edit`.
use std::collections::BTreeSet;

use exec_domain::reliability::ServiceError;
use serde_json::{json, Map, Value};

use super::{plan, Call, Output, Plan};
use crate::studio::{host::errors, video::commands::timeline::validate_timeline_ops};

const MAX_TIMELINE_READ_LIMIT: u64 = 400;

fn non_negative_frame(
    arguments: &Map<String, Value>,
    key: &str,
) -> Result<Option<u64>, ServiceError> {
    match arguments.get(key) {
        None => Ok(None),
        Some(value) => value.as_u64().map(Some).ok_or_else(errors::invalid),
    }
}

pub(super) fn timeline_read(arguments: &Map<String, Value>) -> Result<Plan, ServiceError> {
    let mut forwarded = Map::new();
    if let Some(include_val) = arguments.get("include") {
        let items = include_val.as_array().ok_or_else(errors::invalid)?;
        if items.is_empty() || items.len() > 3 {
            return Err(errors::invalid());
        }
        let mut seen = BTreeSet::new();
        for item in items {
            let section = item.as_str().ok_or_else(errors::invalid)?;
            if !matches!(section, "settings" | "tracks" | "clips") || !seen.insert(section) {
                return Err(errors::invalid());
            }
        }
        forwarded.insert("include".into(), include_val.clone());
    }
    let from_f = non_negative_frame(arguments, "from_f")?;
    let to_f = non_negative_frame(arguments, "to_f")?;
    if let (Some(from), Some(to)) = (from_f, to_f) {
        if to < from {
            return Err(errors::invalid());
        }
    }
    if let Some(from) = from_f {
        forwarded.insert("from_f".into(), json!(from));
    }
    if let Some(to) = to_f {
        forwarded.insert("to_f".into(), json!(to));
    }
    if let Some(limit_val) = arguments.get("limit") {
        let limit = limit_val.as_u64().ok_or_else(errors::invalid)?;
        if !(1..=MAX_TIMELINE_READ_LIMIT).contains(&limit) {
            return Err(errors::invalid());
        }
        forwarded.insert("limit".into(), json!(limit));
    }
    Ok(plan(
        Call::Tool {
            tool: "canvas_timeline_read",
            args: Value::Object(forwarded),
        },
        None,
        false,
        Output::Value,
    ))
}

pub(super) fn timeline_edit(arguments: &Map<String, Value>) -> Result<Plan, ServiceError> {
    let ops = arguments
        .get("ops")
        .and_then(Value::as_array)
        .ok_or_else(errors::invalid)?;
    validate_timeline_ops(ops)?;
    Ok(plan(
        Call::Tool {
            tool: "canvas_timeline_edit",
            args: json!({"ops": ops}),
        },
        None,
        true,
        Output::Value,
    ))
}
