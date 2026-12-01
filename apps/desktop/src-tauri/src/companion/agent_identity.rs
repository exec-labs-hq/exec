//! The coding agent and model a companion pill names.

use serde::{Deserialize, Serialize};

use super::MAX_AGENT_CHARS;

/// The coding agent and model doing the work. A model name never exists without its id.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AgentIdentity {
    pub harness_id: String,
    pub harness_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_name: Option<String>,
}

fn valid_agent_text(text: &str) -> bool {
    !text.trim().is_empty()
        && text.chars().count() <= MAX_AGENT_CHARS
        && !text.chars().any(char::is_control)
}

impl AgentIdentity {
    pub(super) fn validate(&self) -> Result<(), String> {
        let model_ok = match (&self.model_id, &self.model_name) {
            (None, None) => true,
            (Some(id), Some(name)) => valid_agent_text(id) && valid_agent_text(name),
            _ => false,
        };
        if valid_agent_text(&self.harness_id) && valid_agent_text(&self.harness_name) && model_ok {
            Ok(())
        } else {
            Err("That agent is not valid.".into())
        }
    }
}
