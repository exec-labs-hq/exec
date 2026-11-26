//! Every tool this app offers agents, registered with execd's MCP hub as one
//! provider over the app's daemon connection.

use std::time::Duration;

use exec_daemon::client::ToolProvider;
use exec_daemon::wire::WireToolContext;
use exec_mcp_protocol::tool::{ErrorCode, ToolDescriptor, ToolError, ToolOutcome};
use serde_json::Value;
use tauri::AppHandle;

use crate::artifacts::mcp::{self as artifacts, ArtifactTools};
use crate::browser::mcp::BrowserTools;
use crate::computer::tools::{self as computer, ComputerTools};
use crate::screen_grant::tools::ScreenTools;
use crate::studio::mcp::StudioTools;

/// Canvas and video tools share the daemon-retained call context (contracts 12.1).
fn studio_tool(name: &str) -> bool {
    name.starts_with("canvas_") || name.starts_with("video_")
}

pub struct AgentTools {
    app: AppHandle,
    permits: crate::mcp_effect::Permits,
    artifacts: ArtifactTools,
    browser: BrowserTools,
    computer: ComputerTools,
    studio: StudioTools,
    screen: ScreenTools,
}

impl AgentTools {
    pub fn new(app: AppHandle) -> Self {
        Self {
            app: app.clone(),
            permits: crate::mcp_effect::Permits::default(),
            artifacts: ArtifactTools::new(app.clone()),
            browser: BrowserTools::new(app.clone()),
            computer: ComputerTools::new(app.clone()),
            studio: StudioTools::new(app.clone()),
            screen: ScreenTools::new(app),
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
        tools.extend(self.studio.catalog());
        tools.extend(self.artifacts.catalog());
        tools.extend(self.screen.catalog());
        tools
    }

    fn instructions(&self) -> Option<String> {
        let parts = [
            self.browser.instructions(),
            self.computer.instructions(),
            self.studio.instructions(),
            self.artifacts.instructions(),
            self.screen.instructions(),
        ];
        let joined = parts.into_iter().flatten().collect::<Vec<_>>().join("\n\n");
        (!joined.is_empty()).then_some(joined)
    }

    fn call(&self, session: &str, tool: &str, arguments: Value, timeout: Duration) -> ToolOutcome {
        if studio_tool(tool) {
            // The plain path carries no daemon context: a Canvas call without it is never served.
            return Err(ToolError::new(
                ErrorCode::NotAllowed,
                "This session's access is not valid.",
            ));
        }
        if tool.starts_with(artifacts::PREFIX) {
            return self
                .artifacts
                .call_with_context(session, None, tool, arguments, timeout);
        }
        if ScreenTools::owns(tool) {
            // Looking is granted to one verified conversation, so a call without context is refused.
            return self
                .screen
                .call_with_context(None, tool, arguments, timeout);
        }
        self.owner(tool).call(session, tool, arguments, timeout)
    }

    fn call_with_context(
        &self,
        session: &str,
        context: Option<&WireToolContext>,
        tool: &str,
        arguments: Value,
        timeout: Duration,
    ) -> ToolOutcome {
        let lease = self.permits.begin(session).ok_or_else(|| {
            ToolError::new(ErrorCode::NotAllowed, "This session's access is not valid.")
        })?;
        let _authority = crate::mcp_effect::enter(&self.app, context, Some(lease.permit()))?;
        if studio_tool(tool) {
            return self
                .studio
                .call_with_context(session, context, tool, arguments, timeout);
        }
        if tool.starts_with(artifacts::PREFIX) {
            return self
                .artifacts
                .call_with_context(session, context, tool, arguments, timeout);
        }
        if ScreenTools::owns(tool) {
            return self
                .screen
                .call_with_context(context, tool, arguments, timeout);
        }
        let result = self.owner(tool).call(session, tool, arguments, timeout);
        crate::mcp_effect::check().map_err(|_| {
            ToolError::new(ErrorCode::NotAllowed, "This session's access is not valid.")
        })?;
        result
    }

    fn session_ended(&self, session: &str) {
        self.permits.end(session);
        self.browser.session_ended(session);
        self.computer.session_ended(session);
        self.studio.session_ended(session);
    }

    fn connection_ended(&self) {
        self.permits.close();
        self.browser.connection_ended();
        self.computer.connection_ended();
        self.studio.connection_ended();
        self.screen.connection_ended();
    }
}
