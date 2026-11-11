//! Where the pill lets the person send spoken work, and the one place that checks the list.
//!
//! The Console owns the call, so it decides what can be offered. The shell keeps the list only to
//! refuse a pick that was never offered: the pill window is the least trusted caller here.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

/// Tasks plus the most recent projects. The pill shows them in a scrolling list, so this bounds
/// what one message can make the shell hold and the pill draw.
pub const MAX_CHOICES: usize = 32;

/// Longest id or name accepted. A name is shown on one truncated line.
const MAX_TEXT_CHARS: usize = 80;

/// What a pick on the pill is a pick of.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChoiceKind {
    /// Where spoken work goes: Tasks or a project.
    Place,
    /// Which coding agent does it.
    Agent,
    /// Which of the current agent's models does it.
    Model,
    /// How hard the current model thinks.
    Effort,
}

/// One place spoken work can go. The id is opaque to the shell and chosen by the Console.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DestinationChoice {
    pub id: String,
    pub name: String,
}

pub(super) fn valid_text(text: &str) -> bool {
    !text.trim().is_empty()
        && text.chars().count() <= MAX_TEXT_CHARS
        && !text.chars().any(char::is_control)
}

/// Refuse a list the pill could not honestly show: too long, repeated ids, or a current place
/// or agent that is not in the list. An empty list with nothing selected means "no picker".
pub fn validate(choices: &[DestinationChoice], selected: Option<&str>) -> Result<(), String> {
    let mut seen = HashSet::new();
    let well_formed = choices.len() <= MAX_CHOICES
        && choices.iter().all(|choice| {
            valid_text(&choice.id) && valid_text(&choice.name) && seen.insert(&choice.id)
        });
    let selected_listed = selected.is_none_or(|id| choices.iter().any(|choice| choice.id == id));
    if well_formed && selected_listed {
        Ok(())
    } else {
        Err("Those choices are not valid.".into())
    }
}

#[cfg(test)]
#[path = "choices_tests.rs"]
mod tests;
