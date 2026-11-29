//! Monotonic renderer lease and native lifecycle reset for voice unlock state.

use std::sync::{Arc, PoisonError};

use tauri::Manager;

use super::VoiceSettingsState;

#[derive(Default)]
pub(super) struct VoiceUnlockLease {
    current_owner: Option<u64>,
    highest_owner: u64,
}

pub(super) type LockChangeHook = Arc<dyn Fn(bool) + Send + Sync>;

impl VoiceSettingsState {
    /// Whether voice is currently unlocked by an active lease owner.
    pub fn voice_unlocked(&self) -> bool {
        self.hotkey.is_unlocked()
    }

    /// See [`super::voice_keys_pause`].
    #[cfg(test)]
    pub fn set_keys_paused(&self, paused: bool) {
        self.apply_voice_lease(paused, None);
    }

    /// Whether the app is holding voice: no talk key, wake phrase, tray item or launcher may start one.
    pub fn keys_paused(&self) -> bool {
        self.hotkey.is_paused()
    }

    /// Apply a lease-fenced voice lock/unlock transition. Returns `true` if `keys_paused()` changed.
    pub fn apply_voice_lease(&self, paused: bool, lease: Option<u64>) -> bool {
        let mut guard = self.lease.lock().unwrap_or_else(PoisonError::into_inner);
        let was_paused = self.hotkey.is_paused();
        match lease.filter(|&id| id > 0) {
            Some(id) if !paused => {
                if id < guard.highest_owner {
                    return false;
                }
                guard.highest_owner = id;
                guard.current_owner = Some(id);
                self.hotkey.set_paused(false);
                was_paused
            }
            Some(id) => {
                if id > guard.highest_owner {
                    guard.highest_owner = id;
                    guard.current_owner = None;
                    self.hotkey.set_paused(true);
                    !was_paused
                } else if guard.current_owner == Some(id) {
                    guard.current_owner = None;
                    self.hotkey.set_paused(true);
                    !was_paused
                } else {
                    false
                }
            }
            None if !paused => {
                guard.highest_owner = guard.highest_owner.saturating_add(1);
                guard.current_owner = Some(guard.highest_owner);
                self.hotkey.set_paused(false);
                was_paused
            }
            None => {
                guard.current_owner = None;
                self.hotkey.set_paused(true);
                !was_paused
            }
        }
    }

    /// Reset voice back to locked and clear lease epochs so a fresh page starting at lease 1 works.
    pub fn reset_voice_lock(&self) -> bool {
        let mut guard = self.lease.lock().unwrap_or_else(PoisonError::into_inner);
        let was_paused = self.hotkey.is_paused();
        guard.current_owner = None;
        guard.highest_owner = 0;
        self.hotkey.set_paused(true);
        !was_paused
    }

    pub fn set_on_lock_change(&self, hook: impl Fn(bool) + Send + Sync + 'static) {
        *self
            .on_lock_change
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = Some(Arc::new(hook));
    }

    pub(super) fn notify_lock_change(&self, unlocked: bool) {
        let hook = self
            .on_lock_change
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone();
        if let Some(on_lock_change) = hook {
            on_lock_change(unlocked);
        }
    }
}

/// Re-lock voice, reset lease epochs, and tear down active voice/dictation/companion surfaces.
pub(crate) fn lock_voice_for_app(app: &tauri::AppHandle) {
    if let Some(vs) = app.try_state::<Arc<VoiceSettingsState>>() {
        vs.reset_voice_lock();
    }
    crate::voice_input::onboarding::reset(app);
    crate::voice_input::dictation::reset(app);
    crate::companion::clear(app);
    if let Some(slot) = app.try_state::<Arc<crate::BridgeSlot>>() {
        if let Some(bridge) = slot.ready_voice() {
            bridge.set_wake_listening(false);
            tauri::async_runtime::spawn(async move {
                let _ = bridge.end_session().await;
            });
        }
    }
    crate::tray::refresh(app);
}

/// Tear down active onboarding/dictation surfaces on background hide only while voice is still held;
/// an already-unlocked session keeps its background hotkeys and desktop companion pill alive.
pub(crate) fn lock_voice_if_paused(app: &tauri::AppHandle) {
    if app
        .try_state::<Arc<VoiceSettingsState>>()
        .is_none_or(|vs| vs.keys_paused())
    {
        lock_voice_for_app(app);
    }
}
