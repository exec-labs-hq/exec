//! Every tool this app offers agents, registered with execd's MCP hub as one
//! provider over the app's daemon connection.

use std::time::Duration;

use exec_daemon::client::ToolProvider;
use exec_mcp_protocol::tool::{ToolDescriptor, ToolOutcome};
use serde_json::Value;
use tauri::AppHandle;

use crate::browser::mcp::BrowserTools;
use crate::computer::tools::{self as computer, ComputerTools};

pub struct AgentTools {
    browser: BrowserTools,
    computer: ComputerTools,
}

impl AgentTools {
    pub fn new(app: AppHandle) -> Self {
        Self {
            browser: BrowserTools::new(app.clone()),
            computer: ComputerTools::new(app),
        }
    }

    fn owner(&self, tool: &str) -> &dyn ToolProvider {
        if tool.starts_with(computer::PREFIX) {
            &self.computer
        } else {
            &self.browser
        }
    }
}

impl ToolProvider for AgentTools {
    fn catalog(&self) -> Vec<ToolDescriptor> {
        let mut tools = self.browser.catalog();
        tools.extend(self.computer.catalog());
        tools
    }

    fn instructions(&self) -> Option<String> {
        let parts = [self.browser.instructions(), self.computer.instructions()];
        let joined = parts.into_iter().flatten().collect::<Vec<_>>().join("\n\n");
        (!joined.is_empty()).then_some(joined)
    }

    fn call(&self, session: &str, tool: &str, arguments: Value, timeout: Duration) -> ToolOutcome {
        self.owner(tool).call(session, tool, arguments, timeout)
    }

    fn session_ended(&self, session: &str) {
        self.browser.session_ended(session);
        self.computer.session_ended(session);
    }

    fn connection_ended(&self) {
        self.browser.connection_ended();
        self.computer.connection_ended();
    }
}
