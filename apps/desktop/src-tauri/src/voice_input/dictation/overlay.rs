//! Where a take is shown: the voice tab in the corner, or the Console's sidebar while Exec is in front.
//!
//! Why: the person never sees the words as they are spoken, so this is the only sign that dictation
//! is listening, working or finished. There is exactly one corner overlay, the voice tab's own
//! window, and dictation draws its state there rather than opening a window of its own.
//! How it fits: `runner` calls [`Overlay::show`] and [`Overlay::hide`]; the pages ask
//! [`Overlay::current`] when they open late and listen to [`PILL_EVENT`] after that.

use std::sync::{Arc, Mutex, MutexGuard};

use super::model::Pill;
use serde::Serialize;
use tauri::{AppHandle, Emitter};

/// The Console's own page. While it has focus the take shows in its sidebar, not over it.
const CONSOLE: &str = "console";
pub const PILL_EVENT: &str = "dictation:pill";

/// What a page draws. `pill` is `None` while nothing is shown.
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
pub struct View {
    pub pill: Option<Name>,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Name {
    Listening,
    Warning,
    Transcribing,
    Inserted,
    NoField,
    Failed,
    FailedExpired,
    NotConfigured,
}

impl From<Pill> for Name {
    fn from(pill: Pill) -> Self {
        match pill {
            Pill::Listening => Self::Listening,
            Pill::Warning => Self::Warning,
            Pill::Transcribing => Self::Transcribing,
            Pill::Inserted => Self::Inserted,
            Pill::NoField => Self::NoField,
            Pill::Failed => Self::Failed,
            Pill::FailedExpired => Self::FailedExpired,
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct OverlayState {
    view: View,
    /// The take is showing in the Console's sidebar rather than in the corner tab.
    docked: bool,
    /// Onboarding owns the take, so the pill stays inside the Console and never opens the corner window.
    onboarding: bool,
    /// Monotonic counter fencing queued main-thread emissions against newer shows or hides.
    generation: u64,
    /// The pointer or keyboard focus is on the unconfigured notice, so it must not time out under the person.
    held: bool,
    /// Fences dwell timers: every hold, release or show invalidates the timers armed before it.
    dwell: u64,
}

#[derive(Debug, Clone, Copy)]
struct ShowPlan {
    generation: u64,
    console_view: View,
    companion_view: View,
    #[cfg(test)]
    corner_active: bool,
    emit_console: bool,
}

pub struct Overlay {
    state: Arc<Mutex<OverlayState>>,
}

impl Default for Overlay {
    fn default() -> Self {
        Self {
            state: Arc::new(Mutex::new(OverlayState {
                view: View { pill: None },
                docked: false,
                onboarding: false,
                generation: 0,
                held: false,
                dwell: 0,
            })),
        }
    }
}

fn lock_state(state: &Mutex<OverlayState>) -> MutexGuard<'_, OverlayState> {
    state
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

impl Overlay {
    pub fn set_onboarding(&self, enabled: bool) {
        lock_state(&self.state).onboarding = enabled;
    }

    pub fn is_onboarding(&self) -> bool {
        lock_state(&self.state).onboarding
    }

    /// Atomically clear onboarding ownership, returning whether an onboarding take was active.
    pub fn take_onboarding(&self) -> bool {
        std::mem::replace(&mut lock_state(&self.state).onboarding, false)
    }

    /// True iff a dictation pill currently owns the desktop corner window.
    pub fn corner_active(&self) -> bool {
        let state = lock_state(&self.state);
        state.view.pill.is_some() && !state.docked && !state.onboarding
    }

    /// True iff the corner window is showing the full-width unconfigured dictation notice.
    pub fn corner_full(&self) -> bool {
        let state = lock_state(&self.state);
        state.view.pill == Some(Name::NotConfigured) && !state.docked && !state.onboarding
    }

    pub fn is_not_configured(&self) -> bool {
        lock_state(&self.state).view.pill == Some(Name::NotConfigured)
    }

    #[cfg(test)]
    pub fn generation_is(&self, generation: u64) -> bool {
        lock_state(&self.state).generation == generation
    }

    fn show_plan(&self, name: Name, console_is_focused: bool) -> ShowPlan {
        let mut state = lock_state(&self.state);
        let was_docked = state.docked;
        let was_failed = matches!(state.view.pill, Some(Name::Failed | Name::FailedExpired));
        state.generation += 1;
        state.held = false;
        state.dwell += 1;
        // Inside Exec (or during onboarding) the Console carries the take; elsewhere the corner tab does.
        let docked = if name == Name::FailedExpired {
            state.docked
        } else {
            state.onboarding || console_is_focused
        };
        let view = View { pill: Some(name) };
        let none = View { pill: None };
        state.view = view;
        state.docked = docked;
        let is_failed = matches!(view.pill, Some(Name::Failed | Name::FailedExpired));
        ShowPlan {
            generation: state.generation,
            console_view: if docked { view } else { none },
            companion_view: if docked { none } else { view },
            #[cfg(test)]
            corner_active: !docked && !state.onboarding,
            emit_console: docked || was_docked || (was_failed && !is_failed),
        }
    }

    #[cfg(test)]
    pub fn apply_show(&self, pill: Pill, console_is_focused: bool) -> (u64, View, View, bool) {
        self.apply_show_name(Name::from(pill), console_is_focused)
    }

    #[cfg(test)]
    pub fn apply_show_name(&self, name: Name, console_is_focused: bool) -> (u64, View, View, bool) {
        let plan = self.show_plan(name, console_is_focused);
        (
            plan.generation,
            plan.console_view,
            plan.companion_view,
            plan.corner_active,
        )
    }

    pub fn apply_hide(&self) -> u64 {
        let mut state = lock_state(&self.state);
        state.generation += 1;
        state.view = View { pill: None };
        state.docked = false;
        state.generation
    }

    #[cfg(test)]
    pub fn apply_hide_if_generation(&self, expected: u64) -> Option<u64> {
        self.hide_if(expected, None)
    }

    /// What the corner tab draws: the pill only while the take is not docked or in onboarding.
    pub fn current(&self) -> View {
        let state = lock_state(&self.state);
        if state.docked || state.onboarding {
            View { pill: None }
        } else {
            state.view
        }
    }

    /// What the Console's sidebar draws: the pill only while the take is docked there.
    pub fn current_for_console(&self) -> View {
        let state = lock_state(&self.state);
        if state.docked {
            state.view
        } else {
            View { pill: None }
        }
    }

    pub fn show(&self, app: &AppHandle, pill: Pill) {
        let _ = self.show_name(app, Name::from(pill));
    }

    fn show_name(&self, app: &AppHandle, name: Name) -> u64 {
        let focused = if name == Name::FailedExpired || self.is_onboarding() {
            false
        } else {
            crate::companion::is_window_focused(app, CONSOLE)
        };
        let plan = self.show_plan(name, focused);
        crate::companion::sync_dictation(app);
        let state = self.state.clone();
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            if lock_state(&state).generation != plan.generation {
                return;
            }
            if plan.emit_console {
                let _ = handle.emit_to(CONSOLE, PILL_EVENT, plan.console_view);
            }
            let _ = handle.emit_to(
                crate::companion::COMPANION_LABEL,
                PILL_EVENT,
                plan.companion_view,
            );
        });
        plan.generation
    }

    pub fn hide(&self, app: &AppHandle) {
        self.hide_runtime(app);
        crate::companion::sync_dictation(app);
    }

    pub fn hide_runtime<R: tauri::Runtime>(&self, app: &AppHandle<R>) {
        let generation = self.apply_hide();
        self.emit_hide(app, generation);
    }

    fn emit_hide<R: tauri::Runtime>(&self, app: &AppHandle<R>, generation: u64) {
        let state = self.state.clone();
        let handle = app.clone();
        let view = View { pill: None };
        let _ = app.run_on_main_thread(move || {
            if lock_state(&state).generation != generation {
                return;
            }
            let _ = handle.emit_to(CONSOLE, PILL_EVENT, view);
            let _ = handle.emit_to(crate::companion::COMPANION_LABEL, PILL_EVENT, view);
        });
    }
}

#[path = "overlay_dwell.rs"]
mod dwell;

#[cfg(test)]
#[path = "overlay_tests.rs"]
mod tests;
