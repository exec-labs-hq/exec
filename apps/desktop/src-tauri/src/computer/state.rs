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
    fn test_controller_tracking() {
        let state = ComputerState::default();
        assert_eq!(state.controller(), None);
        state.set_controller(Some("Antigravity".into()));
        assert_eq!(state.controller(), Some("Antigravity".into()));
        state.set_controller(None);
        assert_eq!(state.controller(), None);
    }
}


