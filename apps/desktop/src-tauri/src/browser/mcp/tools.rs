//! Running one browser tool call for one agent chat.
//!
//! Page tools act on one of the chat's own tabs (`sessions.rs`). Calls on the
//! same tab take turns; calls on different tabs run in parallel.

use serde_json::{Map, Value};
use tauri::AppHandle;

use exec_mcp_protocol::tool::{ErrorCode, ToolError};

use super::capacity::CapacityExceeded;
use super::schemas::arguments_of;
use super::sessions::AgentTabs;
use super::{bridge, tabs};

/// A browser-call failure classified before it reaches the shared MCP provider.
pub(super) enum BrowserToolError {
    Busy(CapacityExceeded),
    Failed(String),
}

impl BrowserToolError {
    pub(super) fn into_tool_error(self) -> ToolError {
        match self {
            Self::Busy(error) => {
                ToolError::new(ErrorCode::Busy, error.message()).with_details(error.details())
            }
            Self::Failed(message) => ToolError::new(ErrorCode::ToolFailed, message),
        }
    }
}

impl From<String> for BrowserToolError {
    fn from(message: String) -> Self {
        Self::Failed(message)
    }
}

pub(super) fn call(
    app: &AppHandle,
    agent_tabs: &AgentTabs,
    session: &str,
    name: &str,
    arguments: Value,
) -> Result<Value, BrowserToolError> {
    let Some(arguments) = arguments.as_object() else {
        return Err("Tool arguments must be an object.".to_owned().into());
    };
    reject_extra_arguments(name, arguments)?;
    crate::mcp_effect::check().map_err(|error| error.message)?;
    match name {
        "browser_open" => tabs::open(app, agent_tabs, session, required_string(arguments, "url")?)
            .map_err(|error| match error {
                tabs::OpenError::Capacity(error) => BrowserToolError::Busy(error),
                tabs::OpenError::Failed(message) => BrowserToolError::Failed(message),
            }),
        "browser_tabs" => Ok(tabs::list(app, agent_tabs, session)),
        _ => {
            let number = tab_number(arguments)?;
            let tab = agent_tabs.get(session, number, |label| tabs::is_open(app, label))?;
            if name == "browser_close" {
                return tabs::close(app, agent_tabs, session, number, &tab)
                    .map_err(BrowserToolError::from);
            }
            let _turn = tab.take_turn();
            crate::mcp_effect::check().map_err(|error| error.message)?;
            on_page(app, &tab.label, name, arguments).map_err(BrowserToolError::from)
        }
    }
}

/// Run a page tool on the webview `label`. Artifact inspection shares this path, so both
/// surfaces read, click, and type with one argument contract and one evaluation policy.
pub(crate) fn on_page(
    app: &AppHandle,
    label: &str,
    name: &str,
    arguments: &Map<String, Value>,
) -> Result<Value, String> {
    match name {
        "browser_navigate" => {
            let url = required_string(arguments, "url")?;
            bridge::navigate(app, label, url)?;
            Ok(serde_json::json!({ "url": url }))
        }
        "browser_read" => bridge::read(app, label),
        "browser_snapshot" => bridge::snapshot(app, label),
        "browser_click" => {
            let ref_id = optional_i64(arguments, "ref")?;
            let text = optional_string(arguments, "text")?;
            let selector = optional_string(arguments, "selector")?;
            if ref_id.is_none() && text.is_none() && selector.is_none() {
                return Err(
                    "Provide a ref number, visible text, or CSS selector to click.".to_owned(),
                );
            }
            bridge::click(app, label, ref_id, text, selector)
        }
        "browser_type" => {
            let text = required_string(arguments, "text")?;
            let ref_id = optional_i64(arguments, "ref")?;
            let selector = optional_string(arguments, "selector")?;
            let clear = optional_bool(arguments, "clear", false)?;
            let submit = optional_bool(arguments, "submit", false)?;
            bridge::type_text(app, label, ref_id, selector, text, clear, submit)
        }
        "browser_scroll" => {
            let direction = required_string(arguments, "direction")?;
            if !matches!(direction, "up" | "down" | "top" | "bottom") {
                return Err("Direction must be one of: up, down, top, bottom.".to_owned());
            }
            let amount = optional_i64(arguments, "amount")?.unwrap_or(500);
            bridge::scroll(app, label, direction, amount)
        }
        "browser_press_key" => {
            let key = required_string(arguments, "key")?;
            bridge::press_key(app, label, key)
        }
        _ => Err("Unknown browser tool.".to_owned()),
    }
}

fn tab_number(arguments: &Map<String, Value>) -> Result<u32, String> {
    optional_i64(arguments, "tab")?
        .and_then(|number| u32::try_from(number).ok())
        .filter(|number| *number >= 1)
        .ok_or_else(|| {
            "'tab' is required: a tab number from browser_open or browser_tabs.".to_owned()
        })
}

fn optional_string<'a>(
    arguments: &'a Map<String, Value>,
    name: &str,
) -> Result<Option<&'a str>, String> {
    match arguments.get(name) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) if !value.trim().is_empty() => Ok(Some(value.trim())),
        Some(Value::String(_)) => Err("A web address or text cannot be blank.".to_owned()),
        Some(_) => Err("The argument must be text.".to_owned()),
    }
}

fn required_string<'a>(arguments: &'a Map<String, Value>, name: &str) -> Result<&'a str, String> {
    optional_string(arguments, name)?.ok_or_else(|| format!("'{name}' is required."))
}

fn optional_i64(arguments: &Map<String, Value>, name: &str) -> Result<Option<i64>, String> {
    match arguments.get(name) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(n)) => n
            .as_i64()
            .map(Some)
            .ok_or_else(|| format!("'{name}' must be an integer.")),
        Some(_) => Err(format!("'{name}' must be an integer.")),
    }
}

fn optional_bool(
    arguments: &Map<String, Value>,
    name: &str,
    default: bool,
) -> Result<bool, String> {
    match arguments.get(name) {
        None | Some(Value::Null) => Ok(default),
        Some(Value::Bool(b)) => Ok(*b),
        Some(_) => Err(format!("'{name}' must be a boolean.")),
    }
}

fn reject_extra_arguments(name: &str, arguments: &Map<String, Value>) -> Result<(), String> {
    let allowed = arguments_of(name).ok_or_else(|| "Unknown browser tool.".to_owned())?;
    if arguments.keys().any(|key| !allowed.contains(key)) {
        return Err("The browser tool received an unsupported argument.".to_owned());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use exec_mcp_protocol::tool::ErrorCode;

    use super::super::capacity::{BrowserTabCapacity, CapacityExceeded};
    use super::{reject_extra_arguments, tab_number, BrowserToolError};

    #[test]
    fn capacity_refusals_are_retryable_busy_errors() {
        let error = BrowserToolError::Busy(CapacityExceeded::Session {
            capacity: BrowserTabCapacity::new(8, 24),
            tabs: vec![1, 2],
        })
        .into_tool_error();

        assert_eq!(error.code, ErrorCode::Busy);
        assert!(error.code.retryable());
        assert_eq!(
            error.details,
            Some(json!({
                "resource": "browser_tab",
                "scope": "session",
                "session": { "active": 8, "limit": 8 },
                "global": { "active": 24, "limit": 24 },
                "tabs": [1, 2],
                "close": { "tool": "browser_close", "argument": "tab" },
            }))
        );
    }

    #[test]
    fn tool_arguments_reject_unknown_fields() {
        let args = json!({ "tab": 1, "url": "https://example.com", "token": "no" });
        assert!(reject_extra_arguments("browser_navigate", args.as_object().unwrap()).is_err());

        let click_args = json!({ "tab": 1, "ref": 1, "extra": "invalid" });
        assert!(reject_extra_arguments("browser_click", click_args.as_object().unwrap()).is_err());

        assert!(reject_extra_arguments("browser_unknown", json!({}).as_object().unwrap()).is_err());
    }

    #[test]
    fn tool_arguments_accept_valid_fields() {
        let click_args = json!({ "tab": 2, "ref": 2, "text": "Click me" });
        assert!(reject_extra_arguments("browser_click", click_args.as_object().unwrap()).is_ok());

        let type_args = json!({ "tab": 1, "text": "test", "clear": true, "submit": true });
        assert!(reject_extra_arguments("browser_type", type_args.as_object().unwrap()).is_ok());

        let open_args = json!({ "url": "https://example.com" });
        assert!(reject_extra_arguments("browser_open", open_args.as_object().unwrap()).is_ok());
    }

    #[test]
    fn a_tab_number_is_a_positive_integer() {
        assert_eq!(tab_number(json!({ "tab": 3 }).as_object().unwrap()), Ok(3));
        for bad in [
            json!({}),
            json!({ "tab": 0 }),
            json!({ "tab": -1 }),
            json!({ "tab": "1" }),
        ] {
            assert!(tab_number(bad.as_object().unwrap()).is_err(), "{bad}");
        }
    }
}
