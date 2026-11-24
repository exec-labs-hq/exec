use super::*;

// ---------------------------------------------------------------------------
// Renderer projection
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalAgentDetail {
    /// Read-only display of how a curated agent starts. Never a shell string.
    pub starts_as: String,
    /// Whether a program was found. Deliberately a boolean, not a path.
    ///
    /// A resolved executable is frequently `/Users/<name>/.nvm/...`, so shipping
    /// it to the renderer puts a home directory and an account name into a
    /// surface with no need for either. `location` carries the file name so the
    /// detail view can still say something concrete.
    pub found: bool,
    /// File name of the resolved program, never its directory.
    pub location: Option<String>,
    /// The program a person typed, echoed back so they can edit it.
    ///
    /// Custom definitions only. This is their own input, not something Exec
    /// discovered about their machine, and the editor cannot work without it.
    pub program: Option<String>,
    pub launch_args: Vec<String>,
    pub probe_args: Vec<String>,
    pub editable: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentCatalogItem {
    pub id: String,
    pub experience: &'static str,
    pub source: &'static str,
    pub display_name: String,
    pub description: String,
    pub icon: String,
    pub order: u16,
    pub enabled: bool,
    pub readiness: AgentReadiness,
    pub reason: Option<&'static str>,
    pub version: Option<String>,
    pub installation_url: Option<String>,
    /// Whether a first message can be delivered by starting this agent with it.
    ///
    /// The renderer reads this to choose delivery: with a reviewed prompt form
    /// the message is an argument, which is a contract; without one it is typed
    /// into the agent's interface, which is a heuristic. Answered by native
    /// code because the reviewed form lives here.
    pub accepts_launch_prompt: bool,
    /// Whether this agent can answer one prompt and exit, which is what the
    /// Memory lesson writer needs. Answered by native code because the
    /// reviewed one-shot form lives here.
    pub can_write_lessons: bool,
    pub terminal: TerminalAgentDetail,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalAgentCatalog {
    pub revision: u64,
    pub items: Vec<AgentCatalogItem>,
    /// The terminal view of each Managed chat agent, kept apart from `items` so
    /// Settings, roles and orchestration never see an agent twice.
    pub managed_terminals: Vec<AgentCatalogItem>,
}
