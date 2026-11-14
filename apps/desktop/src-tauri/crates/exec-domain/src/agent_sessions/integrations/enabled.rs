use std::collections::HashSet;

use crate::store::Store;
use crate::terminal_agents::{curated_is_enabled, curated_qualified_id, CURATED_TERMINAL_AGENTS};

use super::super::types::sanitize_display_text;
use super::identity::{is_safe_custom_id, is_safe_integration_id, known_display_name};
use super::types::{EnabledIntegration, SessionSourceKind, UsageSourceKind, MANAGED_INTEGRATIONS};
use super::{canonical_id, capabilities};

/// Resolve the exact integration set Settings has enabled for one user.
/// Agents that were default-on curated terminal integrations before becoming
/// managed chat. Their history and usage stay visible until Settings turns them
/// off, independent of managed-chat enablement (which stays an explicit opt-in).
const PREVIOUSLY_CURATED: &[&str] = &[
    "copilot",
    "kimi_code",
    "grok_build",
    "antigravity",
    "cursor",
    "hermes",
];

fn historical_visibility_disabled(enabled_ids: &HashSet<String>, id: &str) -> bool {
    let mut spellings = vec![id];
    if id == "antigravity" {
        spellings.push("antigravity_cli");
    }
    spellings.iter().any(|spelling| {
        enabled_ids.contains(&format!("!{spelling}"))
            || enabled_ids.contains(&format!("!terminal:curated:{spelling}"))
    })
}

/// Whether a saved Memory writer route may use an agent that was a default-on
/// curated terminal agent before it became a managed chat agent. The saved
/// route is the user's intent for that private writer only: it is permitted
/// unless the user turned the agent off, through a legacy sentinel or an
/// explicit managed `false` row. `explicit` is the managed row for every
/// spelling of the id. Never a reason to write an enablement row.
pub fn promoted_writer_permitted(
    explicit: &[Option<bool>],
    enabled_ids: &HashSet<String>,
    harness_id: &str,
) -> bool {
    let id = canonical_id(harness_id);
    PREVIOUSLY_CURATED.contains(&id)
        && !explicit.contains(&Some(false))
        && !historical_visibility_disabled(enabled_ids, id)
}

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
        let historical = PREVIOUSLY_CURATED.contains(&descriptor.id)
            && !historical_visibility_disabled(&enabled_ids, descriptor.id);
        if historical
            || enabled_ids.contains(descriptor.id)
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

pub fn fallback_display_name(id: &str) -> String {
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
