//! Admission belongs to one held press, including while its permission read is pending.

use super::{DoubleTap, TalkKeys};
use crate::context::{is_sensitive_context, FocusedApp};

#[derive(Default)]
pub(crate) struct VoiceKeyTracker {
    sequence: u64,
    pending: Option<u64>,
    active: bool,
    taps: DoubleTap,
    tap_keys: Option<TalkKeys>,
}

impl VoiceKeyTracker {
    pub(crate) fn key_down(&mut self, keys: TalkKeys, now_ms: u64) {
        if self.tap_keys != Some(keys) {
            self.taps.reset();
            self.tap_keys = Some(keys);
        }
        self.taps.down(now_ms);
    }

    pub(crate) fn key_up(&mut self, now_ms: u64) -> bool {
        self.taps.up(now_ms)
    }

    pub(crate) fn cancel(&mut self) {
        self.release();
        self.taps.reset();
        self.tap_keys = None;
    }

    pub(crate) fn begin(&mut self, focused: &Option<FocusedApp>) -> Option<u64> {
        if is_sensitive_context(focused) || self.active || self.pending.is_some() {
            return None;
        }
        self.sequence = self.sequence.checked_add(1)?;
        self.pending = Some(self.sequence);
        Some(self.sequence)
    }

    pub(crate) fn is_pending(&self, press: u64) -> bool {
        self.pending == Some(press)
    }

    pub(crate) fn complete(&mut self, press: u64, granted: bool) -> bool {
        if !self.is_pending(press) {
            return false;
        }
        self.pending = None;
        self.active = granted;
        self.active
    }

    pub(crate) fn release(&mut self) -> bool {
        self.pending = None;
        let active = self.active;
        self.active = false;
        active
    }
}

#[cfg(test)]
#[path = "admission_tests.rs"]
mod tests;
