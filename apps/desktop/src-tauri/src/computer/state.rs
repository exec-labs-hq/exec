//! Global state for Computer Use mirror and input authorization.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use super::display::{ComputerDisplayManager, DisplayGeometry};

pub struct ComputerState {
    taken_over: AtomicBool,
    target_app: Mutex<Option<String>>,
    controller: Mutex<Option<String>>,
    display_manager: ComputerDisplayManager,
}

impl Default for ComputerState {
    fn default() -> Self {
        Self {
            taken_over: AtomicBool::new(false),
            target_app: Mutex::new(None),
            controller: Mutex::new(None),
            display_manager: ComputerDisplayManager::new(),
        }
    }
}

impl ComputerState {
    pub fn take_over(&self) {
        self.taken_over.store(true, Ordering::SeqCst);
    }

    pub fn reset(&self) {
        self.taken_over.store(false, Ordering::SeqCst);
    }

    pub fn is_taken_over(&self) -> bool {
        self.taken_over.load(Ordering::SeqCst)
    }

    pub fn set_target_app(&self, app: Option<String>) {
        if let Ok(mut target) = self.target_app.lock() {
            *target = app;
        }
    }

    pub fn target_app(&self) -> Option<String> {
        self.target_app.lock().ok().and_then(|t| t.clone())
    }

    pub fn set_controller(&self, controller: Option<String>) {
        if let Ok(mut current) = self.controller.lock() {
            *current = controller;
        }
    }

    pub fn controller(&self) -> Option<String> {
        self.controller.lock().ok().and_then(|c| c.clone())
    }

    pub fn display_geometry(&self) -> DisplayGeometry {
        self.display_manager.geometry()
    }

    /// Create the agent display if needed. Main thread only.
    pub fn acquire_display(&self) -> DisplayGeometry {
        self.display_manager.acquire()
    }

    /// Remove the agent display. Main thread only.
    pub fn release_display(&self) {
        self.display_manager.release();
    }

    /// A session exists from `/computer/open` until the person closes the mirror.
    pub fn is_active(&self) -> bool {
        self.target_app().is_some()
    }

    /// End the session so no further agent input or frame is served.
    pub fn end_session(&self) {
        self.reset();
        self.set_target_app(None);
        self.set_controller(None);
    }

    /// Why agent input must be refused right now, if it must.
    pub fn input_refusal(&self) -> Option<&'static str> {
        if self.is_taken_over() {
            Some("The person took over control.")
        } else if !self.is_active() {
            Some("Computer use is not active. The person closed it.")
        } else {
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_takeover_lifecycle() {
        let state = ComputerState::default();
        assert!(!state.is_taken_over());
        state.take_over();
        assert!(state.is_taken_over());
        state.reset();
        assert!(!state.is_taken_over());
    }

    #[test]
    fn test_target_app() {
        let state = ComputerState::default();
        assert_eq!(state.target_app(), None);
        state.set_target_app(Some("Google Chrome".into()));
        assert_eq!(state.target_app(), Some("Google Chrome".into()));
        state.set_target_app(None);
        assert_eq!(state.target_app(), None);
    }

    #[test]
    fn agent_input_is_refused_outside_an_open_session() {
        let state = ComputerState::default();
        assert!(state.input_refusal().is_some(), "no session was opened");

        state.set_target_app(Some("Calculator".into()));
        state.set_controller(Some("Codex".into()));
        assert_eq!(state.input_refusal(), None);

        state.take_over();
        assert_eq!(state.input_refusal(), Some("The person took over control."));

        state.end_session();
        assert!(!state.is_active());
        assert!(!state.is_taken_over());
        assert_eq!(state.controller(), None);
        assert!(state.input_refusal().is_some(), "the person closed the mirror");
    }

    #[test]
    fn test_controller_tracking() {
        let state = ComputerState::default();
        assert_eq!(state.controller(), None);
        state.set_controller(Some("Antigravity".into()));
        assert_eq!(state.controller(), Some("Antigravity".into()));
        state.set_controller(None);
        assert_eq!(state.controller(), None);
    }
}


