/// The reviewed session source for an enabled integration.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionSourceKind {
    Transcript(&'static str),
    OpenCodeDatabase,
    AntigravitySummaryDatabase,
    Unsupported,
}

/// The reviewed historical numeric source for an enabled integration.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UsageSourceKind {
    CodexJsonl,
    ClaudeCodeJsonl,
    PiJsonl,
    OpenCodeDatabase,
    Antigravity,
    CopilotDatabase,
    HermesDatabase,
    Unsupported,
}

/// A Settings-enabled integration after aliases and activation policy resolve.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnabledIntegration {
    pub id: String,
    pub display_name: String,
    pub session_source: SessionSourceKind,
    pub usage_source: UsageSourceKind,
}

#[derive(Clone, Copy)]
pub struct ManagedIntegration {
    pub id: &'static str,
    pub display_name: &'static str,
    pub aliases: &'static [&'static str],
}

/// Managed agents are opt-in in Settings. Curated terminal agents are enabled
/// by default and are read from their existing descriptor list.
pub const MANAGED_INTEGRATIONS: &[ManagedIntegration] = &[
    ManagedIntegration {
        id: "claude_code",
        display_name: "Claude Code",
        aliases: &[],
    },
    ManagedIntegration {
        id: "codex",
        display_name: "Codex",
        aliases: &[],
    },
    ManagedIntegration {
        id: "pi",
        display_name: "Pi",
        aliases: &[],
    },
    ManagedIntegration {
        id: "opencode",
        display_name: "OpenCode",
        aliases: &[],
    },
    ManagedIntegration {
        id: "copilot",
        display_name: "Copilot",
        aliases: &[],
    },
    ManagedIntegration {
        id: "kimi_code",
        display_name: "Kimi Code",
        aliases: &[],
    },
    ManagedIntegration {
        id: "grok_build",
        display_name: "Grok Build",
        aliases: &[],
    },
    ManagedIntegration {
        id: "antigravity",
        display_name: "Antigravity",
        aliases: &["antigravity_cli"],
    },
    ManagedIntegration {
        id: "cursor",
        display_name: "Cursor",
        aliases: &[],
    },
    ManagedIntegration {
        id: "muse_code",
        display_name: "Muse Code",
        aliases: &[],
    },
    ManagedIntegration {
        id: "hermes",
        display_name: "Hermes",
        aliases: &[],
    },
    ManagedIntegration {
        id: "omp",
        display_name: "OMP",
        aliases: &[],
    },
];
