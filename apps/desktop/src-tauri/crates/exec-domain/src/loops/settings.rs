//! What a Loop is configured to do besides repeating: which agent works, whether
//! it plans, and what happens to the work tree when the goal is achieved.

use serde::{Deserialize, Serialize};

const MAX_ID_BYTES: usize = 128;
const EFFORTS: &[&str] = &["low", "medium", "high", "xhigh", "max", "ultra"];

/// Whether the agent writes a plan folder before working.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlanPolicy {
    None,
    Agent,
}

impl PlanPolicy {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Agent => "agent",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "none" => Some(Self::None),
            "agent" => Some(Self::Agent),
            _ => None,
        }
    }
}

/// The agent, planning, and clean-up choices of one Loop.
///
/// `harness_id: None` means the person has not chosen an agent yet. Such a Loop
/// can be saved but cannot start, and says so when it is asked to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct LoopSettings {
    pub harness_id: Option<String>,
    pub model_id: Option<String>,
    pub effort: Option<String>,
    pub plan_policy: PlanPolicy,
    pub delete_workspace_on_achieved: bool,
}

impl Default for LoopSettings {
    fn default() -> Self {
        Self {
            harness_id: None,
            model_id: None,
            effort: None,
            plan_policy: PlanPolicy::Agent,
            delete_workspace_on_achieved: true,
        }
    }
}

impl LoopSettings {
    /// Settings that let a Loop start, for fixtures.
    #[cfg(any(test, feature = "test-support"))]
    pub fn codex_for_tests() -> Self {
        Self {
            harness_id: Some("codex".into()),
            ..Self::default()
        }
    }

    pub fn validate(&self) -> Result<(), &'static str> {
        let id_ok = |value: &Option<String>| {
            value
                .as_deref()
                .is_none_or(|text| !text.trim().is_empty() && text.len() <= MAX_ID_BYTES)
        };
        if !id_ok(&self.harness_id) || !id_ok(&self.model_id) {
            return Err("Loop settings are not valid.");
        }
        if self.model_id.is_some() && self.harness_id.is_none() {
            return Err("Loop settings are not valid.");
        }
        if self
            .effort
            .as_deref()
            .is_some_and(|effort| !EFFORTS.contains(&effort))
        {
            return Err("Loop settings are not valid.");
        }
        Ok(())
    }
}

/// Why a Loop's schedule is paused, and who paused it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SchedulePause {
    pub source: PauseSource,
    pub reason: Option<String>,
    pub pursuit_id: Option<String>,
}

/// A person's pause survives a pursuit resuming. The system's does not.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PauseSource {
    User,
    System,
}

impl PauseSource {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "user" => Some(Self::User),
            "system" => Some(Self::System),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_plan_and_clean_up_and_choose_no_agent() {
        let settings = LoopSettings::default();
        assert_eq!(settings.plan_policy, PlanPolicy::Agent);
        assert!(settings.delete_workspace_on_achieved && settings.harness_id.is_none());
        assert!(settings.validate().is_ok());
    }

    #[test]
    fn a_model_needs_an_agent_and_ids_and_effort_are_bounded() {
        let mut settings = LoopSettings {
            model_id: Some("gpt".into()),
            ..LoopSettings::default()
        };
        assert!(settings.validate().is_err(), "a model without an agent");
        settings.harness_id = Some("codex".into());
        assert!(settings.validate().is_ok());
        settings.effort = Some("ludicrous".into());
        assert!(settings.validate().is_err());
        settings.effort = Some("high".into());
        settings.harness_id = Some(" ".into());
        assert!(settings.validate().is_err());
        settings.harness_id = Some("x".repeat(129));
        assert!(settings.validate().is_err());
    }

    #[test]
    fn the_wire_form_is_strict_and_defaults_what_is_missing() {
        let parsed: LoopSettings = serde_json::from_str(r#"{"harnessId":"codex"}"#).unwrap();
        assert_eq!(parsed.harness_id.as_deref(), Some("codex"));
        assert!(parsed.delete_workspace_on_achieved);
        assert!(serde_json::from_str::<LoopSettings>(r#"{"surprise":1}"#).is_err());
        assert_eq!(PlanPolicy::parse("agent"), Some(PlanPolicy::Agent));
        assert_eq!(PauseSource::parse("robot"), None);
    }
}
