//! Memory settings stored in memory.db, and validation of a patch.

use serde::{Deserialize, Serialize};

pub const SETTINGS_VERSION: u32 = 1;

/// Ids of terminal coding agents all begin with this prefix
/// (`terminal:curated:<id>` or `terminal:custom:<id>`); managed ids never do.
pub const TERMINAL_ID_PREFIX: &str = "terminal:";

/// Managed coding agents whose sessions can be run as a private lesson writer.
pub const CERTIFIED_WRITER_AGENTS: &[&str] = &[
    "opencode",
    "claude_code",
    "codex",
    "pi",
    "copilot",
    "kimi_code",
    "grok_build",
    "antigravity_cli",
    "cursor",
    "muse_code",
    "hermes",
    "omp",
];

/// The writer used until the user picks one.
pub const DEFAULT_WRITER_AGENT: &str = "pi";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WriterRouteCandidate {
    pub interface_mode: String,
    pub harness_id: String,
    pub model_id: Option<String>,
    pub model_effort: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WriterRoute {
    pub candidates: Vec<WriterRouteCandidate>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct MemorySettings {
    pub version: u32,
    pub agent_session_write_cap: u32,
    pub lessons_per_day: u32,
    pub writer_route: WriterRoute,
}

impl Default for MemorySettings {
    fn default() -> Self {
        Self {
            version: SETTINGS_VERSION,
            agent_session_write_cap: 10,
            lessons_per_day: 10,
            writer_route: WriterRoute {
                candidates: vec![WriterRouteCandidate {
                    interface_mode: "managed".into(),
                    harness_id: DEFAULT_WRITER_AGENT.into(),
                    model_id: None,
                    model_effort: None,
                }],
            },
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SettingsPatch {
    pub agent_session_write_cap: Option<u32>,
    pub lessons_per_day: Option<u32>,
    pub writer_route: Option<WriterRoute>,
}

impl SettingsPatch {
    /// Range and route rules. There is no classifier setting of any kind.
    pub fn validate(&self) -> Result<(), String> {
        if let Some(cap) = self.agent_session_write_cap {
            if !(1..=50).contains(&cap) {
                return Err("saves per chat must be between 1 and 50".into());
            }
        }
        if let Some(per_day) = self.lessons_per_day {
            if !(1..=100).contains(&per_day) {
                return Err("lessons per day must be between 1 and 100".into());
            }
        }
        if let Some(route) = &self.writer_route {
            validate_route(route)?;
        }
        Ok(())
    }
}

/// `terminal:<curated|custom>:<name>`, so a route that cannot name an agent is
/// refused when saved rather than failing when a lesson is written.
fn is_well_formed_terminal_id(id: &str) -> bool {
    let Some(rest) = id.strip_prefix(TERMINAL_ID_PREFIX) else {
        return false;
    };
    let Some((kind, name)) = rest.split_once(':') else {
        return false;
    };
    matches!(kind, "curated" | "custom")
        && !(kind == "curated" && name == "droid")
        && !name.is_empty()
        && !name.contains(|c: char| c == ':' || c.is_whitespace())
}

fn validate_route(route: &WriterRoute) -> Result<(), String> {
    let count = route.candidates.len();
    if count == 0 {
        return Err("choose a primary lesson writer".into());
    }
    if count > 2 {
        return Err("keep one primary and at most one fallback".into());
    }
    for candidate in &route.candidates {
        if candidate.interface_mode != "managed" && candidate.interface_mode != "terminal" {
            return Err("the lesson writer must be a managed or terminal coding agent".into());
        }
        // The id says which launcher runs it, so a route whose mode disagrees
        // with its id could only ever fail at write time.
        let is_terminal_id = candidate.harness_id.starts_with(TERMINAL_ID_PREFIX);
        if (candidate.interface_mode == "terminal") != is_terminal_id {
            return Err("the lesson writer's mode does not match its coding agent".into());
        }
        if is_terminal_id && !is_well_formed_terminal_id(&candidate.harness_id) {
            return Err("choose a coding agent from the list".into());
        }
        if candidate.interface_mode == "managed"
            && !CERTIFIED_WRITER_AGENTS.contains(&candidate.harness_id.as_str())
        {
            return Err("choose a supported coding agent for lesson writing".into());
        }
    }
    if count == 2 {
        let (a, b) = (&route.candidates[0], &route.candidates[1]);
        if a.harness_id == b.harness_id && a.model_id == b.model_id {
            return Err("choose a different coding agent or model for the fallback".into());
        }
    }
    Ok(())
}

impl MemorySettings {
    pub fn is_valid(&self) -> bool {
        self.version == SETTINGS_VERSION
            && SettingsPatch {
                agent_session_write_cap: Some(self.agent_session_write_cap),
                lessons_per_day: Some(self.lessons_per_day),
                writer_route: Some(self.writer_route.clone()),
            }
            .validate()
            .is_ok()
    }

    pub fn apply(&mut self, patch: SettingsPatch) {
        if let Some(v) = patch.agent_session_write_cap {
            self.agent_session_write_cap = v;
        }
        if let Some(v) = patch.lessons_per_day {
            self.lessons_per_day = v;
        }
        if let Some(v) = patch.writer_route {
            self.writer_route = v;
        }
    }
}

#[cfg(test)]
#[path = "settings_tests.rs"]
mod tests;
