//! The browser tools as agents see them.
//!
//! Every tool but `browser_open` and `browser_tabs` acts on one of the calling
//! chat's own tabs, named by `tab`. There is no implicit "current" tab, so
//! parallel agents, and parallel calls from one agent, never collide.

use serde_json::{json, Map, Value};

pub(super) fn schemas() -> Value {
    json!([
        {
            "name": "browser_open",
            "description": "Open a web address in a new tab of the built-in browser, owned by this chat, and return its tab number. Open several tabs to work on several pages in parallel. Capacity is bounded; if opening fails because it is full, use browser_tabs and browser_close before retrying.",
            "inputSchema": {
                "type": "object",
                "properties": { "url": { "type": "string", "description": "HTTP or HTTPS address." } },
                "required": ["url"],
                "additionalProperties": false
            }
        },
        {
            "name": "browser_tabs",
            "description": "List this chat's open browser tabs: number, address, and title. The additive capacity field reports active and maximum tabs for this chat and all chats.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
        },
        tab_tool("browser_close", "Close one of this chat's browser tabs.", json!({}), &[]),
        tab_tool(
            "browser_navigate",
            "Go to a web address in one of this chat's tabs.",
            json!({ "url": { "type": "string", "description": "HTTP or HTTPS address." } }),
            &["url"],
        ),
        tab_tool(
            "browser_read",
            "Read the title, address, and visible text of one of this chat's tabs.",
            json!({}),
            &[],
        ),
        tab_tool(
            "browser_snapshot",
            "Return an interactive snapshot of a tab's visible elements with numbered references (ref) for clicking or typing.",
            json!({}),
            &[],
        ),
        tab_tool(
            "browser_click",
            "Click an element in a tab by snapshot reference number (ref), visible text, or CSS selector.",
            json!({
                "ref": { "type": "integer", "description": "Element reference number from browser_snapshot." },
                "text": { "type": "string", "description": "Visible text of the element to click." },
                "selector": { "type": "string", "description": "CSS selector of the element to click." }
            }),
            &[],
        ),
        tab_tool(
            "browser_type",
            "Type text into an input field or textarea in a tab by snapshot reference number (ref), CSS selector, or into the focused element.",
            json!({
                "text": { "type": "string", "description": "Text to type into the element." },
                "ref": { "type": "integer", "description": "Element reference number from browser_snapshot." },
                "selector": { "type": "string", "description": "CSS selector of the input element." },
                "clear": { "type": "boolean", "description": "Whether to clear existing text before typing. Default is false." },
                "submit": { "type": "boolean", "description": "Whether to submit the form (press Enter) after typing. Default is false." }
            }),
            &["text"],
        ),
        tab_tool(
            "browser_scroll",
            "Scroll a tab up, down, to top, or to bottom.",
            json!({
                "direction": {
                    "type": "string",
                    "enum": ["up", "down", "top", "bottom"],
                    "description": "Direction to scroll."
                },
                "amount": { "type": "integer", "description": "Pixel amount to scroll for up/down. Default is 500." }
            }),
            &["direction"],
        ),
        tab_tool(
            "browser_press_key",
            "Press a keyboard key in a tab (e.g. Enter, Escape, Tab, Backspace).",
            json!({
                "key": {
                    "type": "string",
                    "description": "Keyboard key to press (e.g. 'Enter', 'Escape', 'Tab', 'Backspace', 'ArrowDown', 'ArrowUp')."
                }
            }),
            &["key"],
        ),
    ])
}

/// The argument names `tool` accepts, from its declaration.
pub(super) fn arguments_of(tool: &str) -> Option<Vec<String>> {
    schemas()
        .as_array()?
        .iter()
        .find(|schema| schema["name"] == tool)?
        .pointer("/inputSchema/properties")?
        .as_object()
        .map(|properties| properties.keys().cloned().collect())
}

/// A tool that acts on one of the chat's tabs: `properties` plus a required `tab`.
fn tab_tool(name: &str, description: &str, properties: Value, required: &[&str]) -> Value {
    let mut properties: Map<String, Value> = match properties {
        Value::Object(properties) => properties,
        _ => Map::new(),
    };
    properties.insert(
        "tab".to_owned(),
        json!({
            "type": "integer",
            "minimum": 1,
            "description": "This chat's tab number, from browser_open or browser_tabs."
        }),
    );
    let mut required: Vec<&str> = required.to_vec();
    required.insert(0, "tab");
    json!({
        "name": name,
        "description": description,
        "inputSchema": {
            "type": "object",
            "properties": properties,
            "required": required,
            "additionalProperties": false
        }
    })
}

#[cfg(test)]
mod tests {
    use super::{arguments_of, schemas};

    #[test]
    fn the_suite_is_complete_and_every_page_tool_needs_a_tab() {
        let schemas = schemas();
        let names: Vec<&str> = schemas
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|tool| tool["name"].as_str())
            .collect();
        assert_eq!(
            names,
            [
                "browser_open",
                "browser_tabs",
                "browser_close",
                "browser_navigate",
                "browser_read",
                "browser_snapshot",
                "browser_click",
                "browser_type",
                "browser_scroll",
                "browser_press_key"
            ]
        );
        for tool in schemas.as_array().unwrap() {
            let takes_tab = !matches!(tool["name"].as_str(), Some("browser_open" | "browser_tabs"));
            let required = tool["inputSchema"]["required"].as_array();
            let requires_tab = required.is_some_and(|required| required[0] == "tab");
            assert_eq!(requires_tab, takes_tab, "{}", tool["name"]);
        }
    }

    #[test]
    fn accepted_arguments_come_from_the_declaration() {
        let mut click = arguments_of("browser_click").unwrap();
        click.sort();
        assert_eq!(click, ["ref", "selector", "tab", "text"]);
        assert_eq!(arguments_of("browser_open").unwrap(), ["url"]);
        assert!(arguments_of("browser_unknown").is_none());
    }
}
