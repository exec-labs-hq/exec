//! How long the unconfigured dictation notice stays up, and when it waits for the person.
//!
//! The notice carries the only way to the fix (Open Settings), so it dwells long enough to read and
//! reach, and it stops timing out while the pointer or keyboard focus is on it. One short-lived task per
//! armed dwell; no timer exists while the notice is hidden or held.

use std::sync::Arc;
use std::time::Duration;

use tauri::AppHandle;

use super::{lock_state, Name, Overlay, View};
use crate::oss::telemetry::{record_refusal, Surface};

/// 8 seconds to read the notice and move to its button.
pub(super) const NOT_CONFIGURED_DWELL: Duration = Duration::from_secs(8);

impl Overlay {
    /// Hides after a dwell timer, unless the notice was replaced, is held, or a newer timer took over.
    pub fn apply_dwell_hide(&self, generation: u64, dwell: u64) -> Option<u64> {
        self.hide_if(generation, Some(dwell))
    }

    pub(super) fn hide_if(&self, expected: u64, dwell: Option<u64>) -> Option<u64> {
        let mut state = lock_state(&self.state);
        if state.generation != expected || state.view.pill.is_none() {
            return None;
        }
        if dwell.is_some_and(|armed| state.held || state.dwell != armed) {
            return None;
        }
        state.generation += 1;
        state.view = View { pill: None };
        state.docked = false;
        state.held = false;
        Some(state.generation)
    }

    /// Pause (`held`) or resume the unconfigured notice's dwell. Returns the `(generation, dwell)` a
    /// fresh timer must carry on release, or `None` when there is nothing to time.
    pub fn apply_hold(&self, held: bool) -> Option<(u64, u64)> {
        let mut state = lock_state(&self.state);
        if state.view.pill != Some(Name::NotConfigured) {
            return None;
        }
        state.held = held;
        state.dwell += 1;
        (!held).then_some((state.generation, state.dwell))
    }

    /// Starts a new dwell for the notice shown at `generation`, or `None` if something replaced it already.
    pub fn apply_begin_dwell(&self, generation: u64) -> Option<u64> {
        let mut state = lock_state(&self.state);
        if state.generation != generation {
            return None;
        }
        state.dwell += 1;
        Some(state.dwell)
    }

    pub fn show_not_configured(self: &Arc<Self>, app: &AppHandle) {
        record_refusal(Surface::Dictation);
        self.set_onboarding(false);
        let generation = self.show_name(app, Name::NotConfigured);
        if let Some(dwell) = self.apply_begin_dwell(generation) {
            self.arm_dwell(app, generation, dwell);
        }
    }

    /// Pointer or focus entered (`held`) or left the notice. Leaving restarts the full dwell.
    pub fn hold_not_configured(self: &Arc<Self>, app: &AppHandle, held: bool) {
        if let Some((generation, dwell)) = self.apply_hold(held) {
            self.arm_dwell(app, generation, dwell);
        }
    }

    fn arm_dwell(self: &Arc<Self>, app: &AppHandle, generation: u64, dwell: u64) {
        let overlay = self.clone();
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(NOT_CONFIGURED_DWELL).await;
            if let Some(next) = overlay.apply_dwell_hide(generation, dwell) {
                overlay.emit_hide(&app, next);
                crate::companion::sync_dictation(&app);
            }
        });
    }
}
