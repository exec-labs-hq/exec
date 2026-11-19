//! Bounded destination presentation. Agent choices keep their separate, smaller contract.

use serde::{Deserialize, Serialize};

use super::choices::{valid_text, DestinationChoice};

/// One new bot, sixteen recent bots, and the existing thirty-one project allowance.
pub const MAX_DESTINATIONS: usize = 48;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DestinationKind {
    NewBot,
    Bot,
    Project,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Appearance {
    Teal,
    Coral,
    Violet,
    Blue,
    Amber,
    Rose,
    Slate,
    Mint,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlaceChoice {
    pub id: String,
    pub name: String,
    /// Missing on older renderers; their tasks/project IDs retain their original meaning.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<DestinationKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub appearance: Option<Appearance>,
}

impl From<DestinationChoice> for PlaceChoice {
    fn from(choice: DestinationChoice) -> Self {
        Self {
            id: choice.id,
            name: choice.name,
            kind: None,
            appearance: None,
        }
    }
}

pub fn validate(choices: &[PlaceChoice], selected: Option<&str>) -> Result<(), String> {
    let mut seen = std::collections::HashSet::new();
    let valid = choices.len() <= MAX_DESTINATIONS
        && choices.iter().all(|choice| {
            let kind = choice.kind.unwrap_or(if choice.id == "tasks" {
                DestinationKind::NewBot
            } else {
                DestinationKind::Project
            });
            let identity = match kind {
                DestinationKind::NewBot => choice.id == "tasks" && choice.appearance.is_none(),
                DestinationKind::Bot => choice.id.strip_prefix("personal:").is_some_and(valid_text),
                DestinationKind::Project => {
                    choice.id.strip_prefix("project:").is_some_and(valid_text)
                        && choice.appearance.is_none()
                }
            };
            identity
                && valid_text(&choice.id)
                && valid_text(&choice.name)
                && seen.insert(&choice.id)
        });
    if valid && selected.is_none_or(|id| choices.iter().any(|choice| choice.id == id)) {
        Ok(())
    } else {
        Err("Those destinations are not valid.".into())
    }
}

#[cfg(test)]
#[path = "destinations_tests.rs"]
mod tests;
