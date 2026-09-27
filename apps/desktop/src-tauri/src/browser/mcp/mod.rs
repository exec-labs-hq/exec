//! The built-in browser's agent tools.
//!
//! Agents reach them through execd's MCP hub: this app registers them over
//! its daemon connection (`provider.rs`, via `crate::agent_tools`). Each chat
//! works in its own tabs (`sessions.rs`, `tabs.rs`), and each call runs on a
//! page through `tools.rs`, `bridge.rs`, and `script.rs`.

mod bridge;
mod provider;
mod schemas;
mod script;
mod session;
mod sessions;
mod tabs;
mod tools;

pub use provider::BrowserTools;

use tauri::State;

use crate::browser::{AgentBrowserTabSnapshot, BrowserState};

/// Whether agents can reach the browser tools: they do through `exec-mcp`,
/// which execd routes to the tools this app registers when it connects.
#[tauri::command]
pub fn browser_mcp_status() -> BrowserMcpStatus {
    let available = crate::daemon_supervisor::exec_mcp_available();
    BrowserMcpStatus {
        available,
        terminal_cursor_available: available,
    }
}

/// Read the native ownership ledger after subscribing to browser events. This
/// closes the event-registration race without asking the renderer to infer
/// ownership from a child webview it cannot inspect.
#[tauri::command]
pub fn browser_agent_tabs(
    state: State<'_, BrowserState>,
) -> Result<Vec<AgentBrowserTabSnapshot>, String> {
    state.agent_tab_snapshots()
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserMcpStatus {
    available: bool,
    terminal_cursor_available: bool,
}
