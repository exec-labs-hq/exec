//! Exact 14 built-in agent identifiers and normalization rules.

pub const HARNESS_CLAUDE_CODE: &str = "claude_code";
pub const HARNESS_CODEX: &str = "codex";
pub const HARNESS_PI: &str = "pi";
pub const HARNESS_OPENCODE: &str = "opencode";

pub const HARNESS_ANTIGRAVITY: &str = "antigravity";
pub const HARNESS_COPILOT: &str = "copilot";
pub const HARNESS_CURSOR: &str = "cursor";
pub const HARNESS_DROID: &str = "droid";
pub const HARNESS_COMMAND_CODE: &str = "command_code";
pub const HARNESS_GROK_BUILD: &str = "grok_build";
pub const HARNESS_HERMES: &str = "hermes";
pub const HARNESS_KIMI_CODE: &str = "kimi_code";
pub const HARNESS_PRIME_AGENT: &str = "prime_agent";
pub const HARNESS_QWEN_CODE: &str = "qwen_code";

/// The exact 14 built-in agent identifiers accepted by Exec Memory.
pub static CANONICAL_HARNESS_IDS: &[&str] = &[
    HARNESS_CLAUDE_CODE,
    HARNESS_CODEX,
    HARNESS_PI,
    HARNESS_OPENCODE,
    HARNESS_ANTIGRAVITY,
    HARNESS_COPILOT,
    HARNESS_CURSOR,
    HARNESS_DROID,
    HARNESS_COMMAND_CODE,
    HARNESS_GROK_BUILD,
    HARNESS_HERMES,
    HARNESS_KIMI_CODE,
    HARNESS_PRIME_AGENT,
    HARNESS_QWEN_CODE,
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AgentCategory {
    Managed,
    Terminal,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentMeta {
    pub harness_id: &'static str,
    pub display_name: &'static str,
    pub category: AgentCategory,
}

pub static BUILTIN_AGENT_CATALOG: &[AgentMeta] = &[
    AgentMeta {
        harness_id: HARNESS_CLAUDE_CODE,
        display_name: "Claude Code",
        category: AgentCategory::Managed,
    },
    AgentMeta {
        harness_id: HARNESS_CODEX,
        display_name: "Codex",
        category: AgentCategory::Managed,
    },
    AgentMeta {
        harness_id: HARNESS_PI,
        display_name: "Pi",
        category: AgentCategory::Managed,
    },
    AgentMeta {
        harness_id: HARNESS_OPENCODE,
        display_name: "OpenCode",
        category: AgentCategory::Managed,
    },
    AgentMeta {
        harness_id: HARNESS_ANTIGRAVITY,
        display_name: "Antigravity",
        category: AgentCategory::Terminal,
    },
    AgentMeta {
        harness_id: HARNESS_COPILOT,
        display_name: "Copilot",
        category: AgentCategory::Terminal,
    },
    AgentMeta {
        harness_id: HARNESS_CURSOR,
        display_name: "Cursor",
        category: AgentCategory::Terminal,
    },
    AgentMeta {
        harness_id: HARNESS_DROID,
        display_name: "Droid",
        category: AgentCategory::Terminal,
    },
    AgentMeta {
        harness_id: HARNESS_COMMAND_CODE,
        display_name: "Command Code",
        category: AgentCategory::Terminal,
    },
    AgentMeta {
        harness_id: HARNESS_GROK_BUILD,
        display_name: "Grok Build",
        category: AgentCategory::Terminal,
    },
    AgentMeta {
        harness_id: HARNESS_HERMES,
        display_name: "Hermes",
        category: AgentCategory::Terminal,
    },
    AgentMeta {
        harness_id: HARNESS_KIMI_CODE,
        display_name: "Kimi Code",
        category: AgentCategory::Terminal,
    },
    AgentMeta {
        harness_id: HARNESS_PRIME_AGENT,
        display_name: "Prime Agent",
        category: AgentCategory::Terminal,
    },
    AgentMeta {
        harness_id: HARNESS_QWEN_CODE,
        display_name: "Qwen Code",
        category: AgentCategory::Terminal,
    },
];

/// Normalizes a harness identifier, mapping legacy aliases to canonical forms.
/// Returns None if the identifier is not recognized as a built-in agent.
pub fn normalize_harness_id(raw: &str) -> Option<&'static str> {
    if raw == "antigravity_cli" {
        return Some(HARNESS_ANTIGRAVITY);
    }
    CANONICAL_HARNESS_IDS.iter().copied().find(|&id| id == raw)
}

pub fn is_valid_harness(id: &str) -> bool {
    normalize_harness_id(id).is_some()
}

pub fn get_agent_meta(harness_id: &str) -> Option<&'static AgentMeta> {
    let normalized = normalize_harness_id(harness_id)?;
    BUILTIN_AGENT_CATALOG
        .iter()
        .find(|meta| meta.harness_id == normalized)
}
