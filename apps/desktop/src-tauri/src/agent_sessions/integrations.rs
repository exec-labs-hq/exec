//! Canonical integration identity and Settings-derived observability scope.
//!
//! A coding agent can be represented by a managed harness, a curated terminal
//! agent, or a user-defined terminal entry.  Observability must not duplicate
//! those lists, because a list that drifts from Settings either hides enabled
//! work or surfaces work from an integration the person turned off.

use std::collections::HashSet;

use crate::store::Store;
use crate::terminal_agents::{
    curated_is_enabled, curated_qualified_id, CURATED_TERMINAL_AGENTS, CURATED_TERMINAL_PREFIX,
};

use super::types::sanitize_display_text;

/// The reviewed session source for an enabled integration.
///
/// `Unsupported` is a deliberate capability, not a failed source.  It lets a
/// newly added curated or custom agent appear in both products immediately,
/// without pretending Exec knows how to parse that vendor's private history.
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
    Unsupported,
}

/// A Settings-enabled integration after aliases and activation policy resolve.
///
/// This is the sole input to both Agent Sessions and Usage.  It contains no
/// executable path, source path, credentials, or renderer-controlled values.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnabledIntegration {
    pub id: String,
    pub display_name: String,
    pub session_source: SessionSourceKind,
    pub usage_source: UsageSourceKind,
}

#[derive(Clone, Copy)]
struct ManagedIntegration {
    id: &'static str,
    display_name: &'static str,
    aliases: &'static [&'static str],
}

/// Managed agents are opt-in in their Settings inventory.  Curated terminal
/// agents are intentionally enabled by default and are added from their one
/// existing descriptor list below.
const MANAGED_INTEGRATIONS: &[ManagedIntegration] = &[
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
];

/// Normalize legacy ids before a setting, source record, icon, join, or resume
/// decision can observe them.  The Core pack still uses the legacy spelling in
/// durable historical bindings, so this boundary is intentionally compatible.
pub fn canonical_id(id: &str) -> &str {
    match id {
        "antigravity_cli" => "antigravity",
        other => other,
    }
}

/// Resolve the Settings integration represented by a persisted harness id.
///
/// Exec conversations predate the unified registry, so they can carry a
/// managed id, a `chat:` id, or a curated terminal id.  The renderer must
/// apply the same enablement decision regardless of that historical spelling.
/// Custom terminal ids intentionally remain whole because Settings stores them
/// under their full `terminal:custom:` key.
pub fn integration_id_for_harness(harness_id: &str) -> &str {
    if let Some(id) = harness_id.strip_prefix("chat:") {
        return canonical_id(id);
    }
    if let Some(id) = harness_id.strip_prefix(CURATED_TERMINAL_PREFIX) {
        return canonical_id(id);
    }
    canonical_id(harness_id)
}

/// Return the reviewed source capabilities for a canonical integration id.
///
/// New curated agents automatically resolve to `Unsupported`, which keeps the
/// visibility contract without granting an unreviewed parser permission.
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
        "droid" => (
            SessionSourceKind::Transcript("droid"),
            UsageSourceKind::Unsupported,
        ),
        "opencode" => (
            SessionSourceKind::OpenCodeDatabase,
            UsageSourceKind::OpenCodeDatabase,
        ),
        "antigravity" => (
            SessionSourceKind::AntigravitySummaryDatabase,
            UsageSourceKind::Unsupported,
        ),
        _ => (SessionSourceKind::Unsupported, UsageSourceKind::Unsupported),
    }
}

/// Resolve the exact integration set Settings has enabled for one user.
///
/// Curated terminal agents retain their established inverse disabled-sentinel
/// semantics.  Managed agents retain their explicit enablement semantics.
/// Custom terminal agents are included only when their own validated stored
/// definition is enabled.  This function never probes executables itself; the
/// caller supplies the set of curated programs already discovered on device.
pub fn resolve_enabled(
    store: &Store,
    user_id: &str,
    installed_curated: &HashSet<String>,
) -> Result<Vec<EnabledIntegration>, String> {
    let enabled_ids = store.enabled_harness_ids(user_id)?;
    let mut resolved = Vec::new();
    let mut seen = HashSet::new();

    for descriptor in CURATED_TERMINAL_AGENTS {
        let qualified = curated_qualified_id(descriptor.id);
        if !curated_is_enabled(&enabled_ids, &qualified) {
            continue;
        }
        // Curated agents are enabled by default, so an uninstalled one would
        // otherwise fill both surfaces with agents the person never had.
        // Surface it only when Exec can actually observe it: it has a reviewed
        // history source, or its program is present on this device.
        let (session_source, usage_source) = capabilities(descriptor.id);
        let has_reviewed_source = session_source != SessionSourceKind::Unsupported
            || usage_source != UsageSourceKind::Unsupported;
        if !has_reviewed_source && !installed_curated.contains(descriptor.id) {
            continue;
        }
        push_builtin(
            &mut resolved,
            &mut seen,
            descriptor.id,
            descriptor.display_name,
        );
    }

    for descriptor in MANAGED_INTEGRATIONS {
        if enabled_ids.contains(descriptor.id)
            || descriptor
                .aliases
                .iter()
                .any(|alias| enabled_ids.contains(*alias))
        {
            push_builtin(
                &mut resolved,
                &mut seen,
                descriptor.id,
                descriptor.display_name,
            );
        }
    }

    // Preserve visibility for a built-in managed integration that a newer
    // Harness Host knows but this native build has not yet learned a reader
    // for.  The raw setting key is never treated as a parser instruction.
    for raw_id in &enabled_ids {
        if raw_id.starts_with('!') || raw_id.starts_with("terminal:") {
            continue;
        }
        let id = canonical_id(raw_id);
        if !is_safe_integration_id(id) {
            continue;
        }
        if let Some(display_name) = known_display_name(id) {
            push_builtin(&mut resolved, &mut seen, id, display_name);
        } else if seen.insert(id.to_string()) {
            let (session_source, usage_source) = capabilities(id);
            resolved.push(EnabledIntegration {
                id: id.to_string(),
                display_name: fallback_display_name(id),
                session_source,
                usage_source,
            });
        }
    }

    for custom in store.terminal_agent_definitions(user_id)? {
        if !custom.enabled || !is_safe_custom_id(&custom.id) || !seen.insert(custom.id.clone()) {
            continue;
        }
        let display_name = sanitize_display_text(&custom.label)
            .unwrap_or_else(|| "Custom coding agent".to_string());
        resolved.push(EnabledIntegration {
            id: custom.id,
            display_name,
            session_source: SessionSourceKind::Unsupported,
            usage_source: UsageSourceKind::Unsupported,
        });
    }

    resolved.sort_by(|left, right| {
        left.display_name
            .cmp(&right.display_name)
            .then(left.id.cmp(&right.id))
    });
    Ok(resolved)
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

fn push_builtin(
    resolved: &mut Vec<EnabledIntegration>,
    seen: &mut HashSet<String>,
    raw_id: &str,
    display_name: &str,
) {
    let id = canonical_id(raw_id);
    if !seen.insert(id.to_string()) {
        return;
    }
    let (session_source, usage_source) = capabilities(id);
    resolved.push(EnabledIntegration {
        id: id.to_string(),
        display_name: display_name.to_string(),
        session_source,
        usage_source,
    });
}

fn is_safe_integration_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id.chars().all(|character| {
            character.is_ascii_lowercase() || character.is_ascii_digit() || character == '_'
        })
}

fn is_safe_custom_id(id: &str) -> bool {
    id.starts_with("terminal:custom:")
        && id.len() <= 128
        && id.chars().all(|character| {
            character.is_ascii_lowercase()
                || character.is_ascii_digit()
                || matches!(character, ':' | '-' | '_')
        })
}

fn fallback_display_name(id: &str) -> String {
    id.split('_')
        .filter(|part| !part.is_empty())
        .map(|part| {
            let mut characters = part.chars();
            match characters.next() {
                Some(first) => first.to_ascii_uppercase().to_string() + characters.as_str(),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn antigravity_legacy_id_normalizes_before_capability_lookup() {
        assert_eq!(canonical_id("antigravity_cli"), "antigravity");
        assert_eq!(
            capabilities("antigravity_cli").0,
            SessionSourceKind::AntigravitySummaryDatabase
        );
    }

    #[test]
    fn persisted_harness_spellings_share_the_same_settings_id() {
        assert_eq!(
            integration_id_for_harness("terminal:curated:antigravity_cli"),
            "antigravity"
        );
        assert_eq!(integration_id_for_harness("chat:codex"), "codex");
        assert_eq!(
            integration_id_for_harness("terminal:custom:local_agent"),
            "terminal:custom:local_agent"
        );
    }

    #[test]
    fn unreviewed_integration_has_visibility_without_a_parser() {
        assert_eq!(
            capabilities("future_agent"),
            (SessionSourceKind::Unsupported, UsageSourceKind::Unsupported)
        );
    }

    #[test]
    fn unknown_enabled_agent_gets_a_safe_readable_name() {
        assert_eq!(fallback_display_name("future_agent_2"), "Future Agent 2");
    }
}
