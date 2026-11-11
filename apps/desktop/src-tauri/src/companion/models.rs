//! The current agent's models the pill lets the person pick for spoken work, and their effort ladders.
//!
//! Like `choices`, the Console builds this list and the shell only keeps it to refuse a pick that
//! was never offered. Effort belongs to the model, so only the selected model's rungs can be picked.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use super::choices::valid_text;

/// One agent's models. Bounds what one message can make the shell hold.
pub const MAX_MODELS: usize = 96;

/// A model's effort ladder is a few rungs, weakest first.
const MAX_EFFORTS: usize = 8;

/// One rung of a model's effort ladder. The id is the agent's own.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EffortChoice {
    pub id: String,
    pub name: String,
}

/// One model of the current agent. The id is the agent's own.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ModelChoice {
    pub id: String,
    pub name: String,
    /// The agent's recommended model, which the list says so.
    #[serde(default, skip_serializing_if = "is_false")]
    pub is_default: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub efforts: Vec<EffortChoice>,
}

fn is_false(value: &bool) -> bool {
    !*value
}

fn efforts_ok(efforts: &[EffortChoice]) -> bool {
    let mut seen = HashSet::new();
    efforts.len() <= MAX_EFFORTS
        && efforts.iter().all(|effort| {
            valid_text(&effort.id) && valid_text(&effort.name) && seen.insert(&effort.id)
        })
}

/// Refuse a list the pill could not honestly show: too long, repeated ids, a current model that is
/// not listed, or a current effort that the current model does not offer.
pub fn validate(
    models: &[ModelChoice],
    selected: Option<&str>,
    effort: Option<&str>,
) -> Result<(), String> {
    let mut seen = HashSet::new();
    let well_formed = models.len() <= MAX_MODELS
        && models.iter().all(|model| {
            valid_text(&model.id)
                && valid_text(&model.name)
                && efforts_ok(&model.efforts)
                && seen.insert(&model.id)
        });
    let current = selected.and_then(|id| models.iter().find(|model| model.id == id));
    let selected_listed = selected.is_none() || current.is_some();
    let effort_offered = effort.is_none()
        || current.is_some_and(|model| {
            model
                .efforts
                .iter()
                .any(|rung| Some(rung.id.as_str()) == effort)
        });
    if well_formed && selected_listed && effort_offered {
        Ok(())
    } else {
        Err("Those models are not valid.".into())
    }
}

#[cfg(test)]
#[path = "models_tests.rs"]
mod tests;
