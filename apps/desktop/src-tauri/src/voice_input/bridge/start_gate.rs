//! Whether a start of voice must be ignored right now.
//!
//! Why: every way to begin listening (the talk keys, the wake phrase, the tray, the corner launcher)
//! ends in `ptt_start`, `wake_tap` or `lock_handsfree`. One gate there refuses them all, so no new
//! entry point can forget it. A snooze is the person's own timed pause. A hold is the app's: first-run
//! onboarding teaches the keys with pictures, so nothing real may start under it.

use std::sync::Arc;
use std::time::Instant;

use tauri::Manager;

use super::{Inner, Shared};
use crate::voice_settings::VoiceSettingsState;

/// Pure so the rule is tested without an app: held always refuses, a snooze refuses until it ends
/// (and is forgotten once it has).
fn refuses(inner: &mut Inner, held: bool, now: Instant) -> Option<&'static str> {
    if held {
        return Some("held");
    }
    match inner.snoozed_until {
        Some(until) if now < until => Some("snoozed"),
        Some(_) => {
            inner.snoozed_until = None;
            None
        }
        None => None,
    }
}

fn state_held(settings: Option<&VoiceSettingsState>) -> bool {
    settings.is_none_or(VoiceSettingsState::keys_paused)
}

impl Shared {
    /// True when `action` must be ignored. Ignored starts report as accepted, like a snooze, so a
    /// held app shows no error for a press or a spoken wake that was never meant to count.
    pub(super) fn snoozed(&self, action: &str) -> bool {
        let held = state_held(
            self.app
                .try_state::<Arc<VoiceSettingsState>>()
                .as_deref()
                .map(|s| &**s),
        );
        let reason = refuses(&mut self.inner.lock().unwrap(), held, Instant::now());
        match reason {
            Some("held") => {
                tracing::debug!(target: "voice-input", action, "voice action ignored while held")
            }
            Some(reason) => {
                tracing::warn!(target: "voice-input", action, reason, "voice action ignored")
            }
            None => {}
        }
        reason.is_some()
    }

    /// Timed user snooze check for onboarding-scoped starts, where global `keys_paused` is held.
    pub(super) fn snoozed_only(&self, action: &str) -> bool {
        let reason = refuses(
            &mut self
                .inner
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner),
            false,
            Instant::now(),
        );
        if let Some(reason) = reason {
            tracing::warn!(target: "voice-input", action, reason, "voice action ignored");
            return true;
        }
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn a_hold_refuses_every_start_with_no_snooze_set() {
        let mut inner = Inner::default();
        assert_eq!(refuses(&mut inner, true, Instant::now()), Some("held"));
    }

    #[test]
    fn nothing_refuses_when_neither_is_set() {
        let mut inner = Inner::default();
        assert_eq!(refuses(&mut inner, false, Instant::now()), None);
    }

    #[test]
    fn a_snooze_refuses_until_it_ends_then_is_forgotten() {
        let now = Instant::now();
        let mut inner = Inner {
            snoozed_until: Some(now + Duration::from_secs(60)),
            ..Inner::default()
        };
        assert_eq!(refuses(&mut inner, false, now), Some("snoozed"));
        assert_eq!(
            refuses(&mut inner, false, now + Duration::from_secs(61)),
            None
        );
        assert!(inner.snoozed_until.is_none());
    }

    #[test]
    fn missing_or_boot_locked_settings_fail_closed_until_unlocked() {
        assert!(
            state_held(None),
            "missing VoiceSettingsState must fail closed"
        );
        let dir = std::env::temp_dir().join(format!("exec-start-gate-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let state = VoiceSettingsState::open(&dir);
        assert!(
            state_held(Some(&state)),
            "boot-locked state must hold voice"
        );
        state.apply_voice_lease(false, Some(1));
        assert!(!state_held(Some(&state)), "unlocked lease must admit voice");
        state.reset_voice_lock();
        assert!(
            state_held(Some(&state)),
            "reset_voice_lock must re-hold voice"
        );
    }
}
