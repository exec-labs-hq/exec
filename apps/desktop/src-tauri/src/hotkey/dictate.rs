//! The dictation key: one Control key held to dictate, as a state machine over modifier flags.
//!
//! Why: dictation shares the keyboard with every shortcut that uses Control, so what counts as
//! "the person means to dictate" is decided here once, as plain safe code with no OS types.
//! The tap callback (`fn_key.rs`) stays a thin adapter, as it must on the OS input path.
//! How it fits: `fn_key` tap callback -> [`DictateChord`] -> [`Gesture`] -> bounded queue.
//!
//! Plain English: hold the chosen Control key to dictate and let go to finish. If any other key
//! or a mouse button is pressed while it is held, the person was doing a shortcut such as Control
//! plus C, so this reports an abort instead of dictating.

use serde::{Deserialize, Serialize};

use super::chord::{is_down, Gesture, Modifier};

const LEFT_CONTROL: Modifier = Modifier {
    keycode: 59,
    aggregate: 0x0004_0000,
    device: 0x0000_0001,
    family_devices: 0x0000_0001 | 0x0000_2000,
};
const RIGHT_CONTROL: Modifier = Modifier {
    keycode: 62,
    aggregate: 0x0004_0000,
    device: 0x0000_2000,
    family_devices: 0x0000_0001 | 0x0000_2000,
};

/// The Control key held to dictate. Neither can clash with the Option pair that talks to Exec.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DictateKey {
    #[default]
    LeftControl,
    RightControl,
}

impl DictateKey {
    const ALL: [Self; 2] = [Self::LeftControl, Self::RightControl];

    fn modifier(self) -> Modifier {
        match self {
            Self::LeftControl => LEFT_CONTROL,
            Self::RightControl => RIGHT_CONTROL,
        }
    }

    /// Stored as `0` for "dictation off", then one more than the position in [`Self::ALL`].
    pub(super) fn to_raw(key: Option<Self>) -> u8 {
        key.and_then(|key| Self::ALL.iter().position(|candidate| *candidate == key))
            .map_or(0, |position| position as u8 + 1)
    }

    /// An unknown value reads as "off": a stale byte must never start dictating on its own.
    pub(super) fn from_raw(raw: u8) -> Option<Self> {
        usize::from(raw)
            .checked_sub(1)
            .and_then(|position| Self::ALL.get(position).copied())
    }
}

/// Everything remembered between two events. Single-threaded by construction: only the tap
/// callback owns one, so plain fields are enough.
#[derive(Default)]
pub struct DictateChord {
    key: Option<DictateKey>,
    held: bool,
    /// Whether this hold already reported an abort, so key repeat cannot flood the queue.
    aborted: bool,
}

impl DictateChord {
    /// Apply the person's current choice. Returns a release when the choice changes while the
    /// old key is held, so a take is not left open by a key that no longer counts.
    pub fn reconfigure(&mut self, key: Option<DictateKey>) -> Option<Gesture> {
        if self.key == key {
            return None;
        }
        let release = self.held.then_some(Gesture::DictateUp);
        *self = Self {
            key,
            ..Self::default()
        };
        release
    }

    /// One flags-changed event. `keycode` names the key that changed; `flags` is the full state.
    pub fn on_flags(&mut self, keycode: i64, flags: u64) -> Option<Gesture> {
        let modifier = self.key?.modifier();
        if keycode != modifier.keycode {
            return None;
        }
        match (is_down(flags, modifier), self.held) {
            (true, false) => {
                self.held = true;
                self.aborted = false;
                Some(Gesture::DictateDown)
            }
            (false, true) => {
                self.held = false;
                Some(Gesture::DictateUp)
            }
            _ => None,
        }
    }

    /// A key or mouse button other than the dictation key went down.
    pub fn on_other_input(&mut self) -> Option<Gesture> {
        if !self.held || self.aborted {
            return None;
        }
        self.aborted = true;
        Some(Gesture::DictateAbort)
    }
}

#[cfg(test)]
#[path = "dictate_tests.rs"]
mod tests;
