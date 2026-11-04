//! The built-in browser's agent tools.
//!
//! Agents reach them through execd's MCP hub: this app registers them over
//! its daemon connection (`provider.rs`, via `crate::agent_tools`). Each chat
//! works in its own tabs (`sessions.rs`, `tabs.rs`), and each call runs on a
//! page through `tools.rs`, `bridge.rs`, and `script.rs`.

mod bounded;
mod bridge;
mod capacity;
mod provider;
mod schemas;
mod script;
mod session;
mod sessions;
mod tabs;
mod tools;

#[cfg(test)]
mod script_tests;

pub(crate) use bounded::expression as bound_page_script;
pub(crate) use bridge::evaluate as evaluate_on_page;
pub use provider::BrowserTools;
pub(crate) use tools::on_page as run_page_tool;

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
    app: tauri::AppHandle,
    state: State<'_, BrowserState>,
    auth: State<'_, std::sync::Arc<crate::auth::AuthService>>,
) -> Result<Vec<AgentBrowserTabSnapshot>, String> {
    crate::browser::reclaim_stale_account_pages(&app);
    state.agent_tab_snapshots(auth.current_user_id().as_deref())
}

#[derive(serde::Serialize)]
pub struct BrowserAgentCapacity {
    active: usize,
    limit: usize,
}

/// Return aggregate capacity only. It intentionally omits every tab's URL,
/// title, label, session, and ownership information.
#[tauri::command]
pub fn browser_agent_capacity(
    state: State<'_, BrowserState>,
) -> Result<BrowserAgentCapacity, String> {
    let active = state.agent_tab_count()?;
    Ok(BrowserAgentCapacity {
        active,
        limit: capacity::MAX_AGENT_TABS,
    })
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserMcpStatus {
    available: bool,
    terminal_cursor_available: bool,
}
