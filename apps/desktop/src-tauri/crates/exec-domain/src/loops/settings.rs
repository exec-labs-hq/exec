//! What a Loop is configured to do besides repeating: which agent works, whether
//! it plans, and what happens to the work tree when the goal is achieved.

use serde::{Deserialize, Serialize};

const MAX_ID_BYTES: usize = 128;
const MAX_SANDBOX_PROFILE_BYTES: usize = 64;
const EFFORTS: &[&str] = &["low", "medium", "high", "xhigh", "max", "ultra"];
pub const DEFAULT_SANDBOX_PROFILE: &str = "ubuntu-24.04-v1";

/// Validate a sandbox profile identifier (`[a-zA-Z0-9._:-]{1,64}`).
pub fn is_valid_sandbox_profile(profile: &str) -> bool {
    !profile.is_empty()
        && profile.len() <= MAX_SANDBOX_PROFILE_BYTES
        && profile
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b':' | b'-'))
}

/// How a Loop Run isolates its working environment.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IsolationMode {
    #[default]
    ProjectWorktree,
    SandboxPerRun,
}

impl IsolationMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::ProjectWorktree => "project_worktree",
            Self::SandboxPerRun => "sandbox_per_run",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "project_worktree" => Some(Self::ProjectWorktree),
            "sandbox_per_run" => Some(Self::SandboxPerRun),
            _ => None,
        }
    }
}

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
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoopSettings {
    pub harness_id: Option<String>,
    pub model_id: Option<String>,
    pub effort: Option<String>,
    pub plan_policy: PlanPolicy,
    pub delete_workspace_on_achieved: bool,
    pub isolation_mode: IsolationMode,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sandbox_profile: Option<String>,
}

impl Default for LoopSettings {
    fn default() -> Self {
        Self {
            harness_id: None,
            model_id: None,
            effort: None,
            plan_policy: PlanPolicy::Agent,
            delete_workspace_on_achieved: true,
            isolation_mode: IsolationMode::ProjectWorktree,
            sandbox_profile: None,
        }
    }
}

fn default_plan_policy() -> PlanPolicy {
    PlanPolicy::Agent
}
fn default_true() -> bool {
    true
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RawLoopSettings {
    #[serde(default)]
    harness_id: Option<String>,
    #[serde(default)]
    model_id: Option<String>,
    #[serde(default)]
    effort: Option<String>,
    #[serde(default = "default_plan_policy")]
    plan_policy: PlanPolicy,
    #[serde(default = "default_true")]
    delete_workspace_on_achieved: bool,
    #[serde(default)]
    isolation_mode: IsolationMode,
    #[serde(default)]
    sandbox_profile: Option<String>,
}

impl<'de> Deserialize<'de> for LoopSettings {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let raw = RawLoopSettings::deserialize(deserializer)?;
        Ok(Self {
            harness_id: raw.harness_id,
            model_id: raw.model_id,
            effort: raw.effort,
            plan_policy: raw.plan_policy,
            delete_workspace_on_achieved: raw.delete_workspace_on_achieved,
            isolation_mode: raw.isolation_mode,
            sandbox_profile: raw.sandbox_profile,
        }
        .normalized())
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

    /// Fill the default sandbox profile when `SandboxPerRun` omits one.
    pub fn normalized(&self) -> Self {
        let mut copy = self.clone();
        if copy.isolation_mode == IsolationMode::SandboxPerRun && copy.sandbox_profile.is_none() {
            copy.sandbox_profile = Some(DEFAULT_SANDBOX_PROFILE.to_string());
        }
        copy
    }

    /// The sandbox profile active for a Run admitted from these settings.
    pub fn effective_sandbox_profile(&self) -> Option<&str> {
        match self.isolation_mode {
            IsolationMode::ProjectWorktree => None,
            IsolationMode::SandboxPerRun => Some(
                self.sandbox_profile
                    .as_deref()
                    .unwrap_or(DEFAULT_SANDBOX_PROFILE),
            ),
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
        if self
            .sandbox_profile
            .as_deref()
            .is_some_and(|profile| !is_valid_sandbox_profile(profile))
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
#[path = "settings_tests.rs"]
mod tests;
