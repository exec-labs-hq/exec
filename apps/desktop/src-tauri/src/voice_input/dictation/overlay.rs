//! Where a take is shown: the voice tab in the corner, or the Console's sidebar while Exec is in front.
//!
//! Why: the person never sees the words as they are spoken, so this is the only sign that dictation
//! is listening, working or finished. There is exactly one corner overlay, the voice tab's own
//! window, and dictation draws its state there rather than opening a window of its own.
//! How it fits: `runner` calls [`Overlay::show`] and [`Overlay::hide`]; the pages ask
//! [`Overlay::current`] when they open late and listen to [`PILL_EVENT`] after that.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use super::model::Pill;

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
        }
    }
}

pub struct Overlay {
    view: Mutex<View>,
    /// The take is showing in the Console's sidebar rather than in the corner tab.
    docked: Arc<AtomicBool>,
    /// Onboarding owns the take, so the pill stays inside the Console and never opens the corner window.
    onboarding: Arc<AtomicBool>,
}

impl Default for Overlay {
    fn default() -> Self {
        Self {
            view: Mutex::new(View { pill: None }),
            docked: Arc::new(AtomicBool::new(false)),
            onboarding: Arc::new(AtomicBool::new(false)),
        }
    }
}

impl Overlay {
    pub fn set_onboarding(&self, enabled: bool) {
        self.onboarding.store(enabled, Ordering::Release);
    }

    pub fn is_onboarding(&self) -> bool {
        self.onboarding.load(Ordering::Acquire)
    }

    /// Atomically clear onboarding ownership, returning whether an onboarding take was active.
    pub fn take_onboarding(&self) -> bool {
        self.onboarding.swap(false, Ordering::AcqRel)
    }

    /// What the corner tab draws: the pill only while the take is not docked in the sidebar.
    pub fn current(&self) -> View {
        let view = self.view();
        if self.docked.load(Ordering::Acquire) {
            View { pill: None }
        } else {
            view
        }
    }

    /// What the Console's sidebar draws: the pill only while the take is docked there.
    pub fn current_for_console(&self) -> View {
        let view = self.view();
        if self.docked.load(Ordering::Acquire) {
            view
        } else {
            View { pill: None }
        }
    }

    fn view(&self) -> View {
        *self
            .view
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub fn show(&self, app: &AppHandle, pill: Pill) {
        let view = View {
            pill: Some(Name::from(pill)),
        };
        *self
            .view
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = view;
        let handle = app.clone();
        let docked_flag = self.docked.clone();
        let force_console = self.onboarding.clone();
        let _ = app.run_on_main_thread(move || {
            // Inside Exec (or during onboarding) the Console carries the take; elsewhere the corner tab does.
            let docked = force_console.load(Ordering::Acquire) || console_focused(&handle);
            docked_flag.store(docked, Ordering::Release);
            let none = View { pill: None };
            let _ = handle.emit_to(CONSOLE, PILL_EVENT, if docked { view } else { none });
            let _ = handle.emit_to(
                crate::companion::COMPANION_LABEL,
                PILL_EVENT,
                if docked { none } else { view },
            );
        });
    }

    pub fn hide<R: tauri::Runtime>(&self, app: &AppHandle<R>) {
        let view = View { pill: None };
        *self
            .view
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = view;
        self.docked.store(false, Ordering::Release);
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            let _ = handle.emit_to(CONSOLE, PILL_EVENT, view);
            let _ = handle.emit_to(crate::companion::COMPANION_LABEL, PILL_EVENT, view);
        });
    }
}

fn console_focused(app: &AppHandle) -> bool {
    app.get_webview_window(CONSOLE)
        .is_some_and(|window| window.is_focused().unwrap_or(false))
}

#[cfg(test)]
#[path = "overlay_tests.rs"]
mod tests;
