use crate::terminal_agents::CURATED_TERMINAL_AGENTS;

use super::types::{SessionSourceKind, UsageSourceKind, MANAGED_INTEGRATIONS};

/// Normalize legacy ids before a setting, source record, icon, join, or resume
/// decision can observe them.
pub fn canonical_id(id: &str) -> &str {
    match id {
        "antigravity_cli" => "antigravity",
        other => other,
    }
}

/// Resolve the Settings integration represented by a persisted harness id.
pub fn integration_id_for_harness(harness_id: &str) -> &str {
    if let Some(id) = harness_id.strip_prefix("chat:") {
        return canonical_id(id);
    }
    if let Some(id) = harness_id.strip_prefix(crate::terminal_agents::CURATED_TERMINAL_PREFIX) {
        return canonical_id(id);
    }
    canonical_id(harness_id)
}

/// Return the reviewed source capabilities for a canonical integration id.
pub fn capabilities(id: &str) -> (SessionSourceKind, UsageSourceKind) {
    match canonical_id(id) {
        "codex" => (
            SessionSourceKind::Transcript("codex"),
            UsageSourceKind::CodexJsonl,
        ),
        "claude_code" => (
            SessionSourceKind::Transcript("claude_code"),
            UsageSourceKind::ClaudeCodeJsonl,
        ),
        "pi" => (
            SessionSourceKind::Transcript("pi"),
            UsageSourceKind::PiJsonl,
        ),
        "opencode" => (
            SessionSourceKind::OpenCodeDatabase,
            UsageSourceKind::OpenCodeDatabase,
        ),
        "antigravity" => (
            SessionSourceKind::AntigravitySummaryDatabase,
            UsageSourceKind::Antigravity,
        ),
        "copilot" => (
            SessionSourceKind::Transcript("copilot"),
            UsageSourceKind::CopilotDatabase,
        ),
        "hermes" => (
            SessionSourceKind::Unsupported,
            UsageSourceKind::HermesDatabase,
        ),
        "command_code" => (
            SessionSourceKind::Transcript("command_code"),
            UsageSourceKind::CommandCodeJsonl,
        ),
        "prime_agent" => (
            SessionSourceKind::Transcript("prime_agent"),
            UsageSourceKind::Unsupported,
        ),
        "qwen_code" => (
            SessionSourceKind::Transcript("qwen_code"),
            UsageSourceKind::Unsupported,
        ),
        "grok_build" => (
            SessionSourceKind::Transcript("grok_build"),
            UsageSourceKind::Unsupported,
        ),
        "cursor" => (
            SessionSourceKind::Transcript("cursor"),
            UsageSourceKind::Unsupported,
        ),
        _ => (SessionSourceKind::Unsupported, UsageSourceKind::Unsupported),
    }
}

pub fn known_display_name(id: &str) -> Option<&'static str> {
    if let Some(managed) = MANAGED_INTEGRATIONS
        .iter()
        .find(|descriptor| descriptor.id == canonical_id(id))
    {
        return Some(managed.display_name);
    }
    CURATED_TERMINAL_AGENTS
        .iter()
        .find(|descriptor| descriptor.id == canonical_id(id))
        .map(|descriptor| descriptor.display_name)
}

pub fn is_safe_integration_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id.chars().all(|character| {
            character.is_ascii_lowercase() || character.is_ascii_digit() || character == '_'
        })
}

pub fn is_safe_custom_id(id: &str) -> bool {
    id.starts_with("terminal:custom:")
        && id.len() <= 128
        && id.chars().all(|character| {
            character.is_ascii_lowercase()
                || character.is_ascii_digit()
                || matches!(character, ':' | '-' | '_')
        })
}
