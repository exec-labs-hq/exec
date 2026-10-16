//! What a harness must offer before a Loop may start it.

/// Harnesses whose adapter attaches the Exec tools and hands the session its
/// own capability, so the agent can report. An adapter that cannot is never
/// started by a Loop: it would work and never be able to say it was done.
const EXEC_MCP_HARNESSES: [&str; 6] = [
    "codex",
    "claude_code",
    "copilot",
    "kimi_code",
    "grok_build",
    "pi",
];

pub fn supports_exec_mcp(harness_id: &str) -> bool {
    EXEC_MCP_HARNESSES.contains(&harness_id)
}

/// The name a person knows the agent by, for the words of a pause.
pub fn harness_display_name(harness_id: &str) -> &str {
    match harness_id {
        "codex" => "Codex",
        "claude_code" => "Claude Code",
        "copilot" => "GitHub Copilot",
        "kimi_code" => "Kimi Code",
        "grok_build" => "Grok Build",
        "pi" => "Pi",
        other => other,
    }
}

#[cfg(test)]
mod tests {
    use super::{harness_display_name, supports_exec_mcp};

    #[test]
    fn every_supported_agent_has_a_name_a_person_knows() {
        assert_eq!(harness_display_name("claude_code"), "Claude Code");
        assert_eq!(harness_display_name("unknown_agent"), "unknown_agent");
        for id in [
            "codex",
            "claude_code",
            "copilot",
            "kimi_code",
            "grok_build",
            "pi",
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
            "pi",
        ] {
            assert!(supports_exec_mcp(id), "{id}");
        }
        for id in ["opencode", "command_code", "antigravity_cli", "", "Codex"] {
            assert!(!supports_exec_mcp(id), "{id}");
        }
    }
}
