use serde_json::{json, Value};
use tauri::AppHandle;

use super::tools;

/// Steering the MCP protocol delivers to every client that attaches this server.
///
/// The `initialize` result's `instructions` field is defined by MCP as guidance
/// a client injects into the model's context. This is the one universal channel
/// that reaches every agent through the protocol itself, without per-agent
/// wiring: it names Exec's own browser and forbids falling back to an unrelated
/// global browser skill (for example a `superset browser` skill) that a coding
/// agent might otherwise reach for.
const SERVER_INSTRUCTIONS: &str = concat!(
    "This is Exec's own built-in browser, shown to the user on screen. ",
    "Prefer these tools for all web browsing: browser_open to open or focus the built-in ",
    "browser tab, browser_navigate to go to a URL, browser_read to read visible text, ",
    "browser_snapshot to inspect interactive elements with numbered references, ",
    "browser_click to click elements, browser_type to enter text or submit forms, ",
    "browser_scroll to scroll, and browser_press_key to press keyboard keys. ",
    "Do not use any other browser, browser skill, or browser tool, even if one is installed ",
    "or discoverable here - including exec-computer-use, computer use, terminal-browser, a bundled ",
    "third-party browser skill, a separate computer-use browser, Chrome, curl, fetch, or standalone ",
    "Playwright - merely because the built-in browser is initially closed or a first call fails. ",
    "Use a different browser only when these tools are absent, the user explicitly asks for a ",
    "specific other browser, or a call returns an explicit unsupported or unavailable error."
);

/// Handle one JSON-RPC message. Notifications intentionally have no response.
pub(super) fn handle(app: Option<&AppHandle>, message: Value) -> Option<Value> {
    let id = message.get("id").cloned()?;
    if message.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
        return Some(error(id, -32600, "Invalid JSON-RPC request."));
    }
    let Some(method) = message.get("method").and_then(Value::as_str) else {
        return Some(error(id, -32600, "Invalid JSON-RPC request."));
    };
    let params = message.get("params").cloned().unwrap_or_else(|| json!({}));

    match method {
        "initialize" => Some(success(
            id,
            json!({
                "protocolVersion": "2024-11-05",
                "capabilities": { "tools": { "listChanged": false } },
                "serverInfo": { "name": "exec-browser", "version": "1.0.0" },
                "instructions": SERVER_INSTRUCTIONS
            }),
        )),
        "tools/list" => Some(success(id, json!({ "tools": tools::schemas() }))),
        "tools/call" => {
            let Some(name) = params.get("name").and_then(Value::as_str) else {
                return Some(error(id, -32602, "A tool name is required."));
            };
            let arguments = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            match tools::call(app, name, arguments) {
                Ok(value) => Some(success(
                    id,
                    json!({
                        "content": [{ "type": "text", "text": value.to_string() }],
                        "structuredContent": value,
                        "isError": false
                    }),
                )),
                Err(message) => Some(error(id, -32000, &message)),
            }
        }
        "ping" => Some(success(id, json!({}))),
        _ => Some(error(id, -32601, "Method not found.")),
    }
}

fn success(id: Value, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

fn error(id: Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::handle;

    #[test]
    fn initialize_and_list_have_mcp_shapes() {
        let initialize = handle(
            None,
            json!({ "jsonrpc":"2.0", "id":7, "method":"initialize" }),
        )
        .unwrap();
        assert_eq!(initialize["result"]["protocolVersion"], "2024-11-05");
        assert_eq!(
            initialize["result"]["capabilities"]["tools"]["listChanged"],
            false
        );
        // The universal steering channel must name the built-in browser and
        // forbid falling back to a global browser skill.
        let instructions = initialize["result"]["instructions"].as_str().unwrap();
        assert!(instructions.contains("built-in browser"));
        assert!(instructions.contains("Do not use any other browser"));

        let list = handle(
            None,
            json!({ "jsonrpc":"2.0", "id":"tools", "method":"tools/list" }),
        )
        .unwrap();
        let names = list["result"]["tools"]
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
    fn unknown_tool_is_a_json_rpc_error() {
        let response = handle(
            None,
            json!({
                "jsonrpc":"2.0", "id":3, "method":"tools/call",
                "params":{"name":"not-a-browser-tool", "arguments":{}}
            }),
        )
        .unwrap();
        assert_eq!(response["error"]["code"], -32000);
        assert_eq!(response["id"], 3);
    }
}
