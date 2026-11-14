//! What a harness must offer before a Loop may start it.

/// Harnesses whose adapter attaches the Exec tools and hands the session its
/// own capability, so the agent can report. An adapter that cannot is never
/// started by a Loop: it would work and never be able to say it was done.
const EXEC_MCP_HARNESSES: [&str; 12] = [
    "codex",
    "claude_code",
    "copilot",
    "kimi_code",
    "grok_build",
    "antigravity_cli",
    "cursor",
    "muse_code",
    "hermes",
    "omp",
    "pi",
    "opencode",
];

pub fn supports_exec_mcp(harness_id: &str) -> bool {
    EXEC_MCP_HARNESSES.contains(&harness_id)
}

/// Managed agents whose adapter really blocks file changes for a read-only worker.
/// OpenCode's native tools do not honour the policy, so its adapter refuses to start
/// one rather than pretend.
const READ_ONLY_ENFORCING: [&str; 8] = [
    "codex",
    "claude_code",
    "pi",
    "copilot",
    "kimi_code",
    "antigravity_cli",
    "muse_code",
    "omp",
];

/// Whether a managed worker that must not change files can run on this agent.
pub fn enforces_read_only(harness_id: &str) -> bool {
    READ_ONLY_ENFORCING.contains(&harness_id)
}

/// The name a person knows the agent by, for the words of a pause.
pub fn harness_display_name(harness_id: &str) -> &str {
    match harness_id {
        "codex" => "Codex",
        "claude_code" => "Claude Code",
        "copilot" => "GitHub Copilot",
        "kimi_code" => "Kimi Code",
        "grok_build" => "Grok Build",
        "antigravity_cli" => "Antigravity",
        "cursor" => "Cursor",
        "muse_code" => "Muse Code",
        "hermes" => "Hermes",
        "omp" => "OMP",
        "pi" => "Pi",
        "opencode" => "OpenCode",
        other => other,
    }
}

#[cfg(test)]
mod tests {
    use super::{enforces_read_only, harness_display_name, supports_exec_mcp};

    #[test]
    fn every_supported_agent_has_a_name_a_person_knows() {
        assert_eq!(harness_display_name("claude_code"), "Claude Code");
        assert_eq!(harness_display_name("antigravity_cli"), "Antigravity");
        assert_eq!(harness_display_name("omp"), "OMP");
        assert_eq!(harness_display_name("unknown_agent"), "unknown_agent");
        for id in [
            "codex",
            "claude_code",
            "copilot",
            "kimi_code",
            "grok_build",
            "antigravity_cli",
            "cursor",
            "muse_code",
            "hermes",
            "omp",
            "pi",
            "opencode",
        ] {
            assert_ne!(harness_display_name(id), id, "{id}");
        }
    }

    #[test]
    fn only_adapters_that_pass_the_capability_may_run_a_loop() {
        for id in [
            "codex",
            "claude_code",
            "copilot",
            "kimi_code",
            "grok_build",
            "antigravity_cli",
            "cursor",
            "muse_code",
            "hermes",
            "omp",
            "pi",
            "opencode",
        ] {
            assert!(supports_exec_mcp(id), "{id}");
        }
        for id in ["prime_agent", "", "Codex"] {
            assert!(!supports_exec_mcp(id), "{id}");
        }
    }

    #[test]
    fn read_only_enforcement_matches_reviewed_adapters() {
        for id in [
            "codex",
            "claude_code",
            "pi",
            "copilot",
            "kimi_code",
            "antigravity_cli",
            "muse_code",
            "omp",
        ] {
            assert!(enforces_read_only(id), "{id}");
        }
        for id in ["opencode", "grok_build", "cursor", "hermes"] {
            assert!(!enforces_read_only(id), "{id}");
        }
    }
}
