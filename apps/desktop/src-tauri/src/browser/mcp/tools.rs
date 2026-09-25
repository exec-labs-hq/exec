use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Map, Value};
use tauri::{AppHandle, Emitter, Manager};
use uuid::Uuid;

use crate::browser::BrowserState;

use super::BrowserMcpState;

const OPEN_TIMEOUT: Duration = Duration::from_secs(8);

pub(super) fn schemas() -> Value {
    json!([
        {
            "name": "browser_open",
            "description": "Open or focus the shared built-in browser tab, and optionally navigate it.",
            "inputSchema": {
                "type": "object",
                "properties": { "url": { "type": "string", "description": "Optional web address." } },
                "additionalProperties": false
            }
        },
        {
            "name": "browser_navigate",
            "description": "Navigate the active shared built-in browser tab.",
            "inputSchema": {
                "type": "object",
                "properties": { "url": { "type": "string", "description": "HTTP or HTTPS address." } },
                "required": ["url"],
                "additionalProperties": false
            }
        },
        {
            "name": "browser_read",
            "description": "Read the title, address, and visible text from the active built-in browser tab.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
        },
        {
            "name": "browser_snapshot",
            "description": "Return an interactive snapshot of visible elements with numbered references (ref) for clicking or typing.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
        },
        {
            "name": "browser_click",
            "description": "Click an element in the active tab by snapshot reference number (ref), visible text, or CSS selector.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "ref": { "type": "integer", "description": "Element reference number from browser_snapshot." },
                    "text": { "type": "string", "description": "Visible text of the element to click." },
                    "selector": { "type": "string", "description": "CSS selector of the element to click." }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "browser_type",
            "description": "Type text into an input field or textarea by snapshot reference number (ref), CSS selector, or into the focused element.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "text": { "type": "string", "description": "Text to type into the element." },
                    "ref": { "type": "integer", "description": "Element reference number from browser_snapshot." },
                    "selector": { "type": "string", "description": "CSS selector of the input element." },
                    "clear": { "type": "boolean", "description": "Whether to clear existing text before typing. Default is false." },
                    "submit": { "type": "boolean", "description": "Whether to submit the form (press Enter) after typing. Default is false." }
                },
                "required": ["text"],
                "additionalProperties": false
            }
        },
        {
            "name": "browser_scroll",
            "description": "Scroll the active browser tab up, down, to top, or to bottom.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "direction": {
                        "type": "string",
                        "enum": ["up", "down", "top", "bottom"],
                        "description": "Direction to scroll."
                    },
                    "amount": {
                        "type": "integer",
                        "description": "Pixel amount to scroll for up/down. Default is 500."
                    }
                },
                "required": ["direction"],
                "additionalProperties": false
            }
        },
        {
            "name": "browser_press_key",
            "description": "Press a keyboard key in the active browser tab (e.g. Enter, Escape, Tab, Backspace).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "key": {
                        "type": "string",
                        "description": "Keyboard key to press (e.g. 'Enter', 'Escape', 'Tab', 'Backspace', 'ArrowDown', 'ArrowUp')."
                    }
                },
                "required": ["key"],
                "additionalProperties": false
            }
        }
    ])
}

pub(super) fn call(app: Option<&AppHandle>, name: &str, arguments: Value) -> Result<Value, String> {
    let Some(arguments) = arguments.as_object() else {
        return Err("Tool arguments must be an object.".to_owned());
    };
    reject_extra_arguments(name, arguments)?;
    let app = app.ok_or_else(|| "The browser is unavailable.".to_owned())?;
    let browser = app.state::<BrowserState>();

    match name {
        "browser_open" => {
            let label = ensure_active(app, &browser)?;
            if let Some(url) = optional_string(arguments, "url")? {
                super::bridge::navigate(app, &label, url)?;
                Ok(json!({ "url": url }))
            } else {
                Ok(json!({ "url": current_url(&browser, &label) }))
            }
        }
        "browser_navigate" => {
            let url = required_string(arguments, "url")?;
            let label = ensure_active(app, &browser)?;
            super::bridge::navigate(app, &label, url)?;
            Ok(json!({ "url": url }))
        }
        "browser_read" => {
            let label = ensure_active(app, &browser)?;
            super::bridge::read(app, &label)
        }
        "browser_snapshot" => {
            let label = ensure_active(app, &browser)?;
            super::bridge::snapshot(app, &label)
        }
        "browser_click" => {
            let ref_id = optional_i64(arguments, "ref")?;
            let text = optional_string(arguments, "text")?;
            let selector = optional_string(arguments, "selector")?;
            if ref_id.is_none() && text.is_none() && selector.is_none() {
                return Err(
                    "Provide a ref number, visible text, or CSS selector to click.".to_owned(),
                );
            }
            let label = ensure_active(app, &browser)?;
            super::bridge::click(app, &label, ref_id, text, selector)
        }
        "browser_type" => {
            let text = required_string(arguments, "text")?;
            let ref_id = optional_i64(arguments, "ref")?;
            let selector = optional_string(arguments, "selector")?;
            let clear = optional_bool(arguments, "clear", false)?;
            let submit = optional_bool(arguments, "submit", false)?;
            let label = ensure_active(app, &browser)?;
            super::bridge::type_text(app, &label, ref_id, selector, text, clear, submit)
        }
        "browser_scroll" => {
            let direction = required_string(arguments, "direction")?;
            if !matches!(direction, "up" | "down" | "top" | "bottom") {
                return Err("Direction must be one of: up, down, top, bottom.".to_owned());
            }
            let amount = optional_i64(arguments, "amount")?.unwrap_or(500);
            let label = ensure_active(app, &browser)?;
            super::bridge::scroll(app, &label, direction, amount)
        }
        "browser_press_key" => {
            let key = required_string(arguments, "key")?;
            let label = ensure_active(app, &browser)?;
            super::bridge::press_key(app, &label, key)
        }
        _ => Err("Unknown browser tool.".to_owned()),
    }
}

fn ensure_active(app: &AppHandle, browser: &BrowserState) -> Result<String, String> {
    if let Some(label) = browser.active_label() {
        if app.get_webview(&label).is_some() {
            return Ok(label);
        }
    }

    let state = app.state::<Arc<BrowserMcpState>>();
    let request_id = Uuid::new_v4().simple().to_string();
    let receiver = state.begin_open(request_id.clone())?;
    app.emit("browser://open-request", json!({ "requestId": request_id }))
        .map_err(|_| "The built-in browser could not open a tab.".to_owned())?;
    let label = match receiver.recv_timeout(OPEN_TIMEOUT) {
        Ok(label) => label,
        Err(_) => {
            state.cancel_open(&request_id);
            return Err("The built-in browser did not open a tab.".to_owned());
        }
    };
    if !browser.wait_for_active_label(&label, OPEN_TIMEOUT) {
        return Err("The built-in browser did not become ready.".to_owned());
    }
    if app.get_webview(&label).is_none() {
        return Err("The built-in browser tab is no longer open.".to_owned());
    }
    Ok(label)
}

fn current_url(browser: &BrowserState, label: &str) -> String {
    browser
        .tabs
        .lock()
        .ok()
        .and_then(|tabs| {
            tabs.get(label)
                .and_then(|tab| tab.current().map(str::to_owned))
        })
        .unwrap_or_else(|| "about:blank".to_owned())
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
    let allowed = match name {
        "browser_open" | "browser_navigate" => &["url"][..],
        "browser_read" | "browser_snapshot" => &[][..],
        "browser_click" => &["ref", "text", "selector"][..],
        "browser_type" => &["text", "ref", "selector", "clear", "submit"][..],
        "browser_scroll" => &["direction", "amount"][..],
        "browser_press_key" => &["key"][..],
        _ => return Err("Unknown browser tool.".to_owned()),
    };
    if arguments.keys().any(|key| !allowed.contains(&key.as_str())) {
        return Err("The browser tool received an unsupported argument.".to_owned());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::{reject_extra_arguments, schemas};

    #[test]
    fn schemas_expose_the_complete_browser_use_suite() {
        let schemas = schemas();
        let names = schemas
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|tool| tool["name"].as_str())
            .collect::<Vec<_>>();
        assert_eq!(
            names,
            [
                "browser_open",
                "browser_navigate",
                "browser_read",
                "browser_snapshot",
                "browser_click",
                "browser_type",
                "browser_scroll",
                "browser_press_key"
            ]
        );
    }

    #[test]
    fn tool_arguments_reject_unknown_fields() {
        let args = json!({ "url": "https://example.com", "token": "no" });
        assert!(reject_extra_arguments("browser_navigate", args.as_object().unwrap()).is_err());

        let click_args = json!({ "ref": 1, "extra": "invalid" });
        assert!(reject_extra_arguments("browser_click", click_args.as_object().unwrap()).is_err());

        let type_args = json!({ "text": "hello", "unknown": 123 });
        assert!(reject_extra_arguments("browser_type", type_args.as_object().unwrap()).is_err());
    }

    #[test]
    fn tool_arguments_accept_valid_fields() {
        let click_args = json!({ "ref": 2, "text": "Click me" });
        assert!(reject_extra_arguments("browser_click", click_args.as_object().unwrap()).is_ok());

        let type_args = json!({ "text": "test", "clear": true, "submit": true });
        assert!(reject_extra_arguments("browser_type", type_args.as_object().unwrap()).is_ok());

        let scroll_args = json!({ "direction": "down", "amount": 300 });
        assert!(reject_extra_arguments("browser_scroll", scroll_args.as_object().unwrap()).is_ok());

        let key_args = json!({ "key": "Enter" });
        assert!(reject_extra_arguments("browser_press_key", key_args.as_object().unwrap()).is_ok());
    }
}
