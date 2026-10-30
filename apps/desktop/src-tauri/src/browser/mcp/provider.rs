//! The built-in browser's tools, offered to agents through execd's MCP hub.
//!
//! The app registers these over its native daemon connection; execd lists
//! them and routes calls back here. Each call runs on a daemon-client worker
//! thread, never the main thread, and bounds itself (`bridge.rs`, `tabs.rs`).
//! Each agent chat works in its own tabs (`sessions.rs`); one instance serves
//! one daemon connection, so a reconnect starts with no agent owning a tab.

use exec_daemon::client::ToolProvider;
use exec_mcp_protocol::tool::{Effect, ToolClass, ToolDescriptor, ToolOutcome, ToolOutput};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

use super::{sessions::AgentTabs, tabs::RELEASED_EVENT};
use crate::browser::closing::release_hidden_agent_page;
use crate::browser::BrowserState;

/// Guidance merged into the hub's `initialize` instructions, which MCP clients
/// inject into the model's context: the one channel that reaches every agent
/// through the protocol itself. It names Exec's own browser and forbids falling
/// back to an unrelated global browser skill an agent might otherwise reach for.
const INSTRUCTIONS: &str = concat!(
    "This is Exec's own built-in browser, shown to the user on screen. ",
    "Prefer these tools for all web browsing. browser_open opens a web address in a new tab ",
    "that belongs to this chat and returns its tab number; pass that number as `tab` to ",
    "browser_navigate, browser_read (visible text), browser_snapshot (interactive elements with ",
    "numbered references), browser_click, browser_type, browser_scroll, and browser_press_key. ",
    "Open one tab per page to work on several pages in parallel; browser_tabs lists this ",
    "chat's tabs and its bounded capacity, and browser_close closes one you no longer need. ",
    "If browser_open reports that capacity is full, close one of your listed tabs before retrying. ",
    "Do not retry browser_open in a loop while capacity is full. ",
    "Do not use any other browser, browser skill, or browser tool, even if one is installed ",
    "or discoverable here - including exec-computer-use, computer use, terminal-browser, a bundled ",
    "third-party browser skill, a separate computer-use browser, Chrome, curl, fetch, or standalone ",
    "Playwright - merely because the built-in browser is initially closed or a first call fails. ",
    "Use a different browser only when these tools are absent, the user explicitly asks for a ",
    "specific other browser, or a call returns an explicit unsupported or unavailable error."
);

/// A call may wait its turn behind another on the same tab, then for the
/// main thread (5 s) and the page (5 s).
const TOOL_TIMEOUT_MS: u64 = 30_000;

pub struct BrowserTools {
    app: AppHandle,
    tabs: AgentTabs,
}

impl BrowserTools {
    pub fn new(app: AppHandle) -> Self {
        Self {
            app,
            tabs: AgentTabs::default(),
        }
    }

    /// Drop every session owned by a terminal daemon connection before it is replaced.
    pub fn connection_ended(&self) {
        self.release(self.tabs.end_all());
    }

    fn release(&self, labels: impl IntoIterator<Item = String>) {
        for label in labels {
            // The socket reader may not block. Mark this page as person-owned
            // and enqueue native reclamation only when no person is viewing it.
            // `release_hidden_agent_page` routes an error to the bounded retry
            // owner, so an unmounted background page cannot outlive its chat.
            self.app.state::<BrowserState>().release_from_agent(&label);
            release_hidden_agent_page(&self.app, &label);
            let _ = self.app.emit(RELEASED_EVENT, json!({ "label": label }));
        }
    }
}

impl ToolProvider for BrowserTools {
    fn catalog(&self) -> Vec<ToolDescriptor> {
        descriptors(&super::schemas::schemas())
    }

    fn instructions(&self) -> Option<String> {
        Some(INSTRUCTIONS.to_owned())
    }

    /// The browser's own bounds are shorter than any deadline execd sends.
    fn call(
        &self,
        session: &str,
        tool: &str,
        arguments: Value,
        _timeout: std::time::Duration,
    ) -> ToolOutcome {
        super::tools::call(&self.app, &self.tabs, session, tool, arguments)
            .map(ToolOutput::from)
            .map_err(super::tools::BrowserToolError::into_tool_error)
    }

    /// The chat's tabs stay open for the person; no agent can reach them now.
    fn session_ended(&self, session: &str) {
        self.release(self.tabs.end(session));
    }

    fn connection_ended(&self) {
        BrowserTools::connection_ended(self);
    }
}

fn descriptors(schemas: &Value) -> Vec<ToolDescriptor> {
    schemas
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|schema| {
            let name = schema.get("name")?.as_str()?.to_owned();
            let effect = match name.as_str() {
                "browser_read" | "browser_snapshot" | "browser_tabs" => Effect::Read,
                "browser_close" => Effect::Write,
                _ => Effect::External,
            };
            Some(ToolDescriptor {
                description: schema.get("description")?.as_str()?.to_owned(),
                input_schema: schema.get("inputSchema")?.clone(),
                name,
                title: None,
                effect,
                scope: None,
                timeout_ms: Some(TOOL_TIMEOUT_MS),
                max_in_flight: None,
                class: ToolClass::Call,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::descriptors;
    use exec_mcp_protocol::tool::Effect;

    #[test]
    fn every_browser_tool_is_offered_with_a_valid_declaration() {
        let tools = descriptors(&super::super::schemas::schemas());
        assert_eq!(tools.len(), 10);
        for tool in &tools {
            tool.validate().unwrap();
        }
        let read = tools
            .iter()
            .find(|tool| tool.name == "browser_read")
            .unwrap();
        assert_eq!(read.effect, Effect::Read);
        let click = tools
            .iter()
            .find(|tool| tool.name == "browser_click")
            .unwrap();
        assert_eq!(click.effect, Effect::External);
        let close = tools
            .iter()
            .find(|tool| tool.name == "browser_close")
            .unwrap();
        assert_eq!(close.effect, Effect::Write);
    }
}
