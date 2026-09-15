use super::super::integrations::canonical_id;
use super::super::providers::adapters;

/// A reviewed source-adapter key for a harness id, kept as a `'static` string.
///
/// Parser and resume behavior are compiled-in concepts. A conversation whose
/// harness has no session-source adapter receives the safe fallback here, but
/// keeps its real Settings identity in `CatalogRow::integration_id`.
pub fn provider_key(harness_id: &str) -> &'static str {
    if canonical_id(harness_id) == "antigravity" {
        return "antigravity";
    }
    for adapter in adapters() {
        if adapter.provider_id() == harness_id {
            return adapter.provider_id();
        }
    }
    // Harnesses Exec can own conversations for without a session source.
    match harness_id {
        "opencode" => "opencode",
        "copilot" => "copilot",
        "kimi_code" => "kimi_code",
        "command_code" => "command_code",
        "grok_build" => "grok_build",
        "antigravity" | "antigravity_cli" => "antigravity",
        _ => "unknown",
    }
}
