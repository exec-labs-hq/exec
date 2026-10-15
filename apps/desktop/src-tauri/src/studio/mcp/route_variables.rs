use exec_domain::reliability::ServiceError;
use serde_json::{Map, Value};

use super::{copy, plan, Call, Output, Plan};
use crate::studio::host::errors;

/// Exact shapes of the copied tools (variables/read.ts, collections.ts); no field is invented.
pub(in crate::studio::mcp) fn combine_variables(results: &[Value]) -> Result<Value, ServiceError> {
    let variables = results.first().ok_or_else(errors::unavailable)?;
    let collections = results.get(1).ok_or_else(errors::unavailable)?;
    let (count, list, groups) = (
        variables.get("count").cloned(),
        variables.get("variables").cloned(),
        collections.get("collections").cloned(),
    );
    match (count, list, groups) {
        (Some(count), Some(list), Some(groups)) => Ok(serde_json::json!({
            "count": count, "variables": list, "collections": groups,
        })),
        _ => Err(errors::unavailable()),
    }
}

pub(super) fn variables(
    arguments: &Map<String, Value>,
    page: Option<String>,
) -> Result<Plan, ServiceError> {
    let action = arguments
        .get("action")
        .and_then(Value::as_str)
        .ok_or_else(errors::invalid)?;
    let (keys, name): (&[&str], &'static str) = match action {
        "create" => (
            &["name", "type", "collection_id", "value"],
            "create_canvas_variable",
        ),
        "set" => (&["id", "mode", "value"], "set_variable"),
        "bind" => (&["node_id", "field", "variable_id"], "bind_variable"),
        "unbind" => (&["node_id", "field"], "unbind_variable"),
        "list" => {
            // Contracts 3.6: list carries only {canvas,action,type?}; it claims no run.
            only_keys(arguments, &["canvas", "action", "type"])?;
            // Native routes every list as a read, whatever the catalog annotation says.
            let first = copy(arguments, &["type"]);
            let calls = vec![
                ("list_variables", first),
                ("list_collections", Value::Object(Map::new())),
            ];
            return Ok(plan(Call::Batch(calls), page, false, Output::Variables));
        }
        _ => return Err(errors::invalid()),
    };
    // Contracts 3.6/3.8: each variant accepts only its own fields plus the verified envelope.
    let mut allowed = vec!["canvas", "action", "run_id"];
    allowed.extend_from_slice(keys);
    only_keys(arguments, &allowed)?;
    Ok(plan(
        Call::Tool {
            tool: name,
            args: copy(arguments, keys),
        },
        page,
        true,
        Output::Value,
    ))
}

/// Refuses any argument key outside `allowed`; the host still owns nested value validation.
fn only_keys(arguments: &Map<String, Value>, allowed: &[&str]) -> Result<(), ServiceError> {
    if arguments.keys().all(|key| allowed.contains(&key.as_str())) {
        Ok(())
    } else {
        Err(errors::invalid())
    }
}
