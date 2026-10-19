//! Memory settings stored in memory.db, and validation of a patch.

use serde::{Deserialize, Serialize};

pub const SETTINGS_VERSION: u32 = 1;

/// Ids of terminal coding agents all begin with this prefix
/// (`terminal:curated:<id>` or `terminal:custom:<id>`); managed ids never do.
pub const TERMINAL_ID_PREFIX: &str = "terminal:";

/// Managed coding agents whose sessions can be run as a private lesson writer.
pub const CERTIFIED_WRITER_AGENTS: &[&str] = &["opencode", "claude_code", "codex", "pi"];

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
            return Err("choose OpenCode, Claude Code, Codex, or Pi for lesson writing".into());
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
mod tests {
    use super::*;

    #[test]
    fn defaults_have_one_managed_primary() {
        let s = MemorySettings::default();
        assert_eq!(s.writer_route.candidates.len(), 1);
        assert_eq!((s.agent_session_write_cap, s.lessons_per_day), (10, 10));
    }

    #[test]
    fn patch_ranges_and_route_rules() {
        assert!(SettingsPatch {
            lessons_per_day: Some(0),
            ..Default::default()
        }
        .validate()
        .is_err());
        assert!(SettingsPatch {
            lessons_per_day: Some(101),
            ..Default::default()
        }
        .validate()
        .is_err());
        assert!(SettingsPatch {
            agent_session_write_cap: Some(51),
            ..Default::default()
        }
        .validate()
        .is_err());
        let dup = WriterRoute {
            candidates: vec![
                WriterRouteCandidate {
                    interface_mode: "managed".into(),
                    harness_id: "codex".into(),
                    model_id: None,
                    model_effort: None,
                },
                WriterRouteCandidate {
                    interface_mode: "managed".into(),
                    harness_id: "codex".into(),
                    model_id: None,
                    model_effort: None,
                },
            ],
        };
        assert!(SettingsPatch {
            writer_route: Some(dup),
            ..Default::default()
        }
        .validate()
        .is_err());
        let terminal = WriterRoute {
            candidates: vec![WriterRouteCandidate {
                interface_mode: "terminal".into(),
                harness_id: "terminal:curated:copilot".into(),
                model_id: None,
                model_effort: None,
            }],
        };
        assert!(SettingsPatch {
            writer_route: Some(terminal),
            ..Default::default()
        }
        .validate()
        .is_ok());
        let invalid_mode = WriterRoute {
            candidates: vec![WriterRouteCandidate {
                interface_mode: "unknown_mode".into(),
                harness_id: "copilot".into(),
                model_id: None,
                model_effort: None,
            }],
        };
        assert!(SettingsPatch {
            writer_route: Some(invalid_mode),
            ..Default::default()
        }
        .validate()
        .is_err());
        assert!(SettingsPatch {
            writer_route: Some(MemorySettings::default().writer_route),
            ..Default::default()
        }
        .validate()
        .is_ok());
    }

    #[test]
    fn unsupported_writer_agent_cannot_be_saved() {
        let mut route = WriterRoute {
            candidates: vec![WriterRouteCandidate {
                interface_mode: "managed".into(),
                harness_id: "unsupported_agent".into(),
                model_id: None,
                model_effort: None,
            }],
        };
        assert!(matches!(
            SettingsPatch { writer_route: Some(route.clone()), ..Default::default() }.validate(),
            Err(message) if message.contains("OpenCode")
        ));
        route.candidates[0].harness_id = "opencode".into();
        assert!(SettingsPatch {
            writer_route: Some(route.clone()),
            ..Default::default()
        }
        .validate()
        .is_ok());
        route.candidates[0].harness_id = "codex".into();
        assert!(SettingsPatch {
            writer_route: Some(route),
            ..Default::default()
        }
        .validate()
        .is_ok());
    }

    #[test]
    fn a_route_mode_must_match_the_kind_of_its_agent_id() {
        let candidate = |mode: &str, id: &str| WriterRoute {
            candidates: vec![WriterRouteCandidate {
                interface_mode: mode.into(),
                harness_id: id.into(),
                model_id: None,
                model_effort: None,
            }],
        };
        for (mode, id) in [
            ("terminal", "pi"),
            ("managed", "terminal:curated:antigravity"),
            ("terminal", "terminal:"),
            ("terminal", "terminal:curated:"),
            ("terminal", "terminal:bogus:agy"),
            ("terminal", "terminal:curated:droid"),
            ("terminal", "terminal:curated:a b"),
            ("terminal", "terminal:curated:a:b"),
        ] {
            assert!(
                SettingsPatch {
                    writer_route: Some(candidate(mode, id)),
                    ..Default::default()
                }
                .validate()
                .is_err(),
                "{mode} with {id}"
            );
        }
    }
}
