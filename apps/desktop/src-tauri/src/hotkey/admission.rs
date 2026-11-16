//! Admission belongs to one held press, including while its permission read is pending.

use crate::context::{is_sensitive_context, FocusedApp};

#[derive(Default)]
pub(crate) struct VoiceKeyTracker {
    sequence: u64,
    pending: Option<u64>,
    active: bool,
    /// The held press switched to hands-free, so its release must not close the microphone.
    locked: bool,
}

impl VoiceKeyTracker {
    /// Command was pressed during an admitted hold. False while the hold is still being admitted
    /// or has already ended, so a stray press never toggles hands-free on its own, and false once the
    /// hold has switched, so a second press in the same hold cannot switch it back.
    pub(crate) fn lock_in_hold(&mut self) -> bool {
        if !self.active || self.locked {
            return false;
        }
        self.locked = true;
        true
    }

    /// Whether the hold that just ended had switched to hands-free. Clears the mark.
    pub(crate) fn take_locked(&mut self) -> bool {
        std::mem::take(&mut self.locked)
    }

    pub(crate) fn cancel(&mut self) {
        self.release();
        self.locked = false;
    }

    pub(crate) fn begin(&mut self, focused: &Option<FocusedApp>) -> Option<u64> {
        if is_sensitive_context(focused) || self.active || self.pending.is_some() {
            return None;
        }
        self.sequence = self.sequence.checked_add(1)?;
        self.locked = false;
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
