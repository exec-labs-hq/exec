//! What the pill shows, and the last place the person put it.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};

use super::choices::{self, ChoiceKind, DestinationChoice};
use super::models::{self, ModelChoice};

/// Longest destination text accepted. It is shown on one truncated line.
const MAX_DESTINATION_CHARS: usize = 80;

/// Longest harness or model id and name accepted. They are shown as icons and one tooltip.
const MAX_AGENT_CHARS: usize = 80;

/// A lesson has at most this many steps (see `exec_domain::manifests::explanation`).
const MAX_LESSON_STEPS: u32 = 40;

/// The session states a live call can be in. Anything else is refused, never drawn.
const SESSION_STATES: &[&str] = &[
    "listening",
    "ptt_capture",
    "ptt_arming",
    "handsfree_locked",
    "on_call",
    "thinking",
    "speaking",
    "acting",
    "background",
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CompanionState {
    pub session_state: String,
    pub muted: bool,
    /// `Tasks`, or `project - agent`.
    pub destination: String,
    /// Ending the call failed while it is still live.
    #[serde(default, skip_serializing_if = "is_false")]
    pub end_failed: bool,
    /// The resolved coding agent and model. Absent means none is known, never a default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<AgentIdentity>,
    /// Present while a lesson is being taught.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lesson: Option<LessonProgress>,
    /// Where the person may send spoken work from the pill. Empty means the pill offers no choice.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub choices: Vec<DestinationChoice>,
    /// The id in `choices` that work goes to now.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selected: Option<String>,
    /// The coding agents the person may pick for spoken work from the pill. `agent` is the current one.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub agents: Vec<DestinationChoice>,
    /// The current agent's models the person may pick from the pill. Empty means the pill offers none.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub models: Vec<ModelChoice>,
    /// The id in `models` that does the work now.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// The effort in use, one of the current model's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
}

fn is_false(value: &bool) -> bool {
    !*value
}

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
    fn validate(&self) -> Result<(), String> {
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

/// Which step of a lesson is playing, out of how many are known so far.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LessonProgress {
    pub step: u32,
    pub total: u32,
}

impl CompanionState {
    /// Whether the Console offered this pick. An effort is only offered for the current model.
    pub fn offers(&self, kind: ChoiceKind, id: &str) -> bool {
        match kind {
            ChoiceKind::Place => self.choices.iter().any(|choice| choice.id == id),
            ChoiceKind::Agent => self.agents.iter().any(|agent| agent.id == id),
            ChoiceKind::Model => self.models.iter().any(|model| model.id == id),
            ChoiceKind::Effort => self
                .models
                .iter()
                .find(|model| Some(model.id.as_str()) == self.model.as_deref())
                .is_some_and(|model| model.efforts.iter().any(|rung| rung.id == id)),
        }
    }

    /// Refuse anything the pill could not honestly show.
    pub fn validate(&self) -> Result<(), String> {
        if !SESSION_STATES.contains(&self.session_state.as_str()) {
            return Err("That call state is not valid.".into());
        }
        let destination = self.destination.trim();
        if destination.is_empty()
            || destination.chars().count() > MAX_DESTINATION_CHARS
            || destination.chars().any(char::is_control)
        {
            return Err("That destination is not valid.".into());
        }
        if let Some(agent) = &self.agent {
            agent.validate()?;
        }
        if let Some(lesson) = self.lesson {
            if lesson.step == 0 || lesson.step > lesson.total || lesson.total > MAX_LESSON_STEPS {
                return Err("That lesson step is not valid.".into());
            }
        }
        choices::validate(&self.choices, self.selected.as_deref())?;
        let current_agent = self.agent.as_ref().map(|agent| agent.harness_id.as_str());
        choices::validate(
            &self.agents,
            current_agent.filter(|_| !self.agents.is_empty()),
        )?;
        models::validate(&self.models, self.model.as_deref(), self.effort.as_deref())
    }
}

/// A control the person used on the pill.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CompanionAction {
    Mute,
    Unmute,
    End,
    OpenConsole,
    StopLesson,
}

/// The last state (in memory only) and the last position (also saved, so it survives a restart).
#[derive(Default)]
pub struct CompanionStore {
    state: Mutex<Option<CompanionState>>,
    position: Mutex<Option<(i32, i32)>>,
    /// The room the open menu has taken, and how much of it is above the pill: `(extra, above)`.
    menu: Mutex<(i32, i32)>,
    /// Counts every show and hide, so a hide that waits for the exit animation can tell it was overtaken.
    shown: AtomicU64,
    /// Counts every menu resize, so the click watcher of a menu that has since changed or closed stops.
    menus: AtomicU64,
    /// Where the position is saved. Set once at startup, when the app data folder is known.
    file: OnceLock<PathBuf>,
}

impl CompanionStore {
    pub fn state(&self) -> Option<CompanionState> {
        self.state.lock().ok().and_then(|guard| guard.clone())
    }

    pub fn set_state(&self, next: Option<CompanionState>) {
        if let Ok(mut guard) = self.state.lock() {
            *guard = next;
        }
    }

    pub fn position(&self) -> Option<(i32, i32)> {
        self.position.lock().ok().and_then(|guard| *guard)
    }

    /// Remember where the window is. The pill, not the window, is what the person placed, so the
    /// room the menu has taken above it is added back.
    pub fn remember_position(&self, at: (i32, i32)) {
        let offset = self.menu_offset();
        if let Ok(mut guard) = self.position.lock() {
            *guard = Some((at.0, at.1 + offset));
        }
    }

    /// How far the window's top edge is above the pill's, because the menu opened above it.
    pub fn menu_offset(&self) -> i32 {
        self.menu.lock().map_or(0, |guard| guard.1)
    }

    /// Note a show or hide and return its number. Only the latest one may finish hiding the window.
    pub fn next_shown(&self) -> u64 {
        self.shown.fetch_add(1, Ordering::SeqCst) + 1
    }

    pub fn latest_shown(&self) -> u64 {
        self.shown.load(Ordering::SeqCst)
    }

    /// Note a menu resize and return its number.
    pub fn next_menu(&self) -> u64 {
        self.menus.fetch_add(1, Ordering::SeqCst) + 1
    }

    pub fn latest_menu(&self) -> u64 {
        self.menus.load(Ordering::SeqCst)
    }

    /// The room the open menu has taken, in points. 0 when none is open.
    pub fn menu_extra(&self) -> i32 {
        self.menu.lock().map_or(0, |guard| guard.0)
    }

    pub fn menu_open(&self) -> bool {
        self.menu.lock().is_ok_and(|guard| guard.0 > 0)
    }

    pub fn set_menu(&self, extra: i32, above: i32) {
        if let Ok(mut guard) = self.menu.lock() {
            *guard = (extra, above);
        }
    }

    /// Start from the position saved by an earlier run. Called once, at startup.
    pub fn attach(&self, data_root: &Path) {
        let path = data_root.join(super::saved::FILE_NAME);
        if let Some(at) = super::saved::load(&path) {
            self.remember_position(at);
        }
        let _ = self.file.set(path);
    }

    /// Save the current position. Dragging moves the window many times a second, so this is called
    /// when the person is done (the call ends) rather than on every move.
    pub fn save_position(&self) {
        let Some(path) = self.file.get() else {
            return;
        };
        let Ok(guard) = self.position.lock() else {
            return;
        };
        let Some(at) = *guard else {
            return;
        };
        if let Err(error) = super::saved::save(path, at) {
            eprintln!(
                "[companion] could not save the pill position ({:?})",
                error.kind()
            );
        }
    }
}

#[cfg(test)]
#[path = "state_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "picks_tests.rs"]
mod picks_tests;
