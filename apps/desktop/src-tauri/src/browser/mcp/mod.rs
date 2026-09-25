//! The app-owned MCP endpoint for the collaborative built-in browser.

mod antigravity;
mod auth;
mod bridge;
mod rpc;
mod script;
mod server;
mod state;
mod token;
mod tools;

pub use state::BrowserMcpState;

use std::sync::Arc;

use tauri::{AppHandle, State};

/// Bind the local endpoint after the browser state exists and before execd starts.
pub fn start(app: &AppHandle, state: Arc<BrowserMcpState>) -> Result<(), String> {
    server::start(app.clone(), state)
}

pub(crate) fn child_environment(state: &BrowserMcpState) -> Option<(String, String)> {
    state
        .endpoint()
        .map(|endpoint| (endpoint.url, endpoint.token))
}

pub fn endpoint_url(state: &BrowserMcpState) -> Option<String> {
    state.endpoint().map(|endpoint| endpoint.url)
}

pub(crate) fn shutdown(state: &BrowserMcpState) {
    antigravity::on_endpoint_drop();
    state.shutdown();
}

/// Report only endpoint readiness. The URL and bearer token never cross into
/// the WebView.
#[tauri::command]
pub fn browser_mcp_status(state: State<'_, Arc<BrowserMcpState>>) -> BrowserMcpStatus {
    let available = state.endpoint().is_some();
    BrowserMcpStatus {
        available,
        terminal_cursor_available: available
            && crate::daemon_supervisor::browser_mcp_bridge_available(),
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserMcpStatus {
    available: bool,
    terminal_cursor_available: bool,
}

/// Complete a browser-tab request created by the Console UI.
#[tauri::command]
pub fn browser_mcp_open_ack(
    state: State<'_, Arc<BrowserMcpState>>,
    browser: State<'_, crate::browser::BrowserState>,
    request_id: String,
    label: String,
) -> Result<(), String> {
    eprintln!("[browser-mcp] browser_mcp_open_ack called: request_id={request_id}, label={label}");
    if request_id.len() != 32
        || !request_id.bytes().all(|byte| byte.is_ascii_hexdigit())
        || label.is_empty()
        || label.len() > 80
        || !label
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        eprintln!(
            "[browser-mcp] browser_mcp_open_ack: INVALID request_id ({}) or label ({})",
            request_id.len(),
            label
        );
        return Err("The browser tab request is invalid.".to_owned());
    }
    browser.set_active(Some(label.clone()));
    let res = state.acknowledge_open(&request_id, label);
    eprintln!("[browser-mcp] acknowledge_open result: {res:?}");
    res
}
