//! Upgrade of saved lesson-writer routes to the current native agents.

use crate::settings::{WriterRoute, WriterRouteCandidate, DEFAULT_WRITER_AGENT};

const CURATED_PREFIX: &str = "terminal:curated:";
/// Terminal writers that became managed agents under the same id.
const PROMOTED_SAME_ID: &[&str] = &["copilot", "kimi_code", "grok_build", "cursor", "hermes"];
/// Agents that no longer exist, in either interface mode.
const RETIRED: &[&str] = &["command_code", "qwen_code"];

/// Rewrites saved routes that name a terminal writer which is now a managed
/// agent (keeping model, effort, and order) or a retired agent (moved to the
/// default writer, without its model, which belonged to another vendor), then
/// drops a fallback that became identical to the primary. Pure and idempotent,
/// so it can run on every settings load without touching stored data.
pub fn migrate_writer_route(route: &mut WriterRoute) {
    for candidate in &mut route.candidates {
        let bare = candidate
            .harness_id
            .strip_prefix(CURATED_PREFIX)
            .unwrap_or(&candidate.harness_id);
        if RETIRED.contains(&bare) {
            *candidate = WriterRouteCandidate {
                interface_mode: "managed".into(),
                harness_id: DEFAULT_WRITER_AGENT.into(),
                model_id: None,
                model_effort: None,
            };
        } else if candidate.interface_mode == "terminal"
            && candidate.harness_id.starts_with(CURATED_PREFIX)
        {
            let promoted = if PROMOTED_SAME_ID.contains(&bare) {
                Some(bare)
            } else if matches!(bare, "antigravity" | "antigravity_cli") {
                Some("antigravity_cli")
            } else {
                None
            };
            if let Some(id) = promoted {
                candidate.interface_mode = "managed".into();
                candidate.harness_id = id.into();
            }
        }
    }
    if route.candidates.len() == 2 {
        let (a, b) = (&route.candidates[0], &route.candidates[1]);
        if a.harness_id == b.harness_id && a.model_id == b.model_id {
            route.candidates.truncate(1);
        }
    }
}

#[cfg(test)]
#[path = "settings_migrate_tests.rs"]
mod tests;
