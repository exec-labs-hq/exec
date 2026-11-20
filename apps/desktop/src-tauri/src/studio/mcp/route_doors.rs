//! The `canvas_call` and `canvas_apply` doors: a tool the agent names, run by the host if it is on its allow-list.
use exec_domain::reliability::ServiceError;
use serde_json::{Map, Value};

use super::{plan, text, Call, Output, Plan};
use crate::studio::host::errors;

/// Host tool names are lowercase words joined by underscores; anything else never reaches the host.
fn valid_tool_name(name: String) -> Result<String, ServiceError> {
    let mut bytes = name.bytes();
    let first_is_letter = bytes.next().is_some_and(|byte| byte.is_ascii_lowercase());
    let rest_is_valid =
        bytes.all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_');
    if first_is_letter && rest_is_valid && name.len() <= 64 {
        Ok(name)
    } else {
        Err(errors::invalid())
    }
}

/// `writes` is the door, not a claim about the tool: the host refuses a tool that does not match it.
pub(super) fn named(
    arguments: &Map<String, Value>,
    page: Option<String>,
    writes: bool,
) -> Result<Plan, ServiceError> {
    let name = text(arguments, "name")?.ok_or_else(errors::invalid)?;
    if exec_mcp_protocol::canvas_drawing::is_drawing_action(&name)
        && (page.is_none() || writes == (name == "read_drawing"))
    {
        return Err(errors::invalid());
    }
    let args = match arguments.get("args") {
        None => Value::Object(Map::new()),
        Some(Value::Object(args)) => Value::Object(args.clone()),
        Some(_) => return Err(errors::invalid()),
    };
    Ok(plan(
        Call::Named {
            tool: valid_tool_name(name)?,
            args,
        },
        page,
        writes,
        Output::Value,
    ))
}

#[cfg(test)]
#[path = "route_doors_tests.rs"]
mod tests;
