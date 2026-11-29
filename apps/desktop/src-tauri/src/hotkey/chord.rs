//! The voice-key gesture machine: modifier flag events in, push-to-talk gestures out.
//!
//! Why: the tap callback in `fn_key.rs` runs on the OS input path and is `unsafe extern "C"`.
//! Every decision about WHICH gesture a key event means lives here instead, as plain safe code
//! with no OS types, so it can be tested on any host and the callback stays a thin adapter.
//! How it fits: `fn_key` tap callback -> [`Chord::on_flags`] -> [`Gesture`] -> bounded queue.
//!
//! Plain English: the person picks one Option key to hold while talking (left by default).
//! Holding it starts push-to-talk; letting go ends it. While it is held, pressing the Command key
//! on the same side switches to hands-free. This file knows the keys; it never talks to the
//! operating system.

use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};

use serde::{Deserialize, Serialize};

use super::dictate::DictateKey;

/// The Option key held to talk. Its Command key on the same side, pressed while it is held,
/// toggles hands-free.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TalkKeys {
    #[default]
    // Choices saved by builds that held a pair of right-hand keys move to the new default.
    #[serde(
        alias = "option_command",
        alias = "option_control",
        alias = "command_control"
    )]
    LeftOption,
    RightOption,
}

/// What the tap observed, in the vocabulary the product cares about.
///
/// A plain `Copy` enum on purpose: it crosses a thread boundary from a context where
/// allocation is not acceptable.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Gesture {
    PushToTalkDown,
    PushToTalkUp,
    /// Command was pressed while the talk key is held: switch to (or out of) hands-free.
    HandsFreeToggle,
    Escape,
    /// The dictation key went down or up (`dictate.rs`).
    DictateDown,
    DictateUp,
    /// Another key or a mouse button went down while the dictation key was held: a shortcut, not dictation.
    DictateAbort,
}

impl Gesture {
    /// Whether this gesture begins something (a talk, a hands-free call, a take). Endings and
    /// Escape are not starts: they must always get through so nothing already open is stranded.
    pub fn starts_input(self) -> bool {
        matches!(
            self,
            Self::PushToTalkDown | Self::HandsFreeToggle | Self::DictateDown
        )
    }
}

/// One physical modifier, described by the three numbers macOS reports for it.
#[derive(Clone, Copy)]
pub(super) struct Modifier {
    /// Virtual keycode carried by the flags-changed event for this exact key.
    pub(super) keycode: i64,
    /// Set while ANY key of this kind (left or right) is down.
    pub(super) aggregate: u64,
    /// Device-dependent bit for THIS physical key, so a held other-side key cannot hide a release.
    pub(super) device: u64,
    /// Device-dependent bits for both keys of this kind.
    pub(super) family_devices: u64,
}

const LEFT_OPTION: Modifier = Modifier {
    keycode: 58,
    aggregate: 0x0008_0000,
    device: 0x0000_0020,
    family_devices: 0x0000_0020 | 0x0000_0040,
};
const RIGHT_OPTION: Modifier = Modifier {
    keycode: 61,
    aggregate: 0x0008_0000,
    device: 0x0000_0040,
    family_devices: 0x0000_0020 | 0x0000_0040,
};
const LEFT_COMMAND: Modifier = Modifier {
    keycode: 55,
    aggregate: 0x0010_0000,
    device: 0x0000_0008,
    family_devices: 0x0000_0008 | 0x0000_0010,
};
const RIGHT_COMMAND: Modifier = Modifier {
    keycode: 54,
    aggregate: 0x0010_0000,
    device: 0x0000_0010,
    family_devices: 0x0000_0008 | 0x0000_0010,
};

impl TalkKeys {
    const ALL: [Self; 2] = [Self::LeftOption, Self::RightOption];

    /// The key held to talk, then the key pressed with it to toggle hands-free.
    fn modifiers(self) -> [Modifier; 2] {
        match self {
            Self::LeftOption => [LEFT_OPTION, LEFT_COMMAND],
            Self::RightOption => [RIGHT_OPTION, RIGHT_COMMAND],
        }
    }

    /// Spoken name used in logs.
    pub fn label(self) -> &'static str {
        match self {
            Self::LeftOption => "left Option (+ left Command for hands-free)",
            Self::RightOption => "right Option (+ right Command for hands-free)",
        }
    }

    fn to_raw(self) -> u8 {
        Self::ALL.iter().position(|keys| *keys == self).unwrap_or(0) as u8
    }

    /// An unknown value falls back to the default: a stale byte must never disable the keys.
    fn from_raw(raw: u8) -> Self {
        Self::ALL.get(usize::from(raw)).copied().unwrap_or_default()
    }
}

/// Is this physical key down, given the flags on an event that concerns it?
///
/// The device bit is exact. Synthetic keyboards (remote desktop, some key remappers) set only
/// the aggregate bit, so with no device bit for either key of the kind the aggregate decides.
pub(super) fn is_down(flags: u64, key: Modifier) -> bool {
    if flags & key.device != 0 {
        return true;
    }
    flags & key.aggregate != 0 && flags & key.family_devices == 0
}

/// The person's current key choice, readable from the tap callback without a lock.
///
/// One atomic and no lock, so the callback can read it without any chance of blocking or of
/// panicking on a poisoned mutex, which would abort the process across the C boundary.
#[derive(Debug)]
pub struct HotkeyConfig {
    keys: AtomicU8,
    /// The dictation key, or "off" (see [`DictateKey::to_raw`]).
    dictate: AtomicU8,
    /// Held until Console unlocks voice, and again during onboarding/sign-out/reload: nothing may
    /// start a real call or take. Starts `true` (default-deny at boot); endings always pass.
    paused: AtomicBool,
}

impl HotkeyConfig {
    pub fn new(keys: TalkKeys) -> Self {
        Self {
            keys: AtomicU8::new(keys.to_raw()),
            dictate: AtomicU8::new(DictateKey::to_raw(None)),
            paused: AtomicBool::new(true),
        }
    }

    pub fn set_paused(&self, paused: bool) {
        self.paused.store(paused, Ordering::Relaxed);
    }

    pub fn is_paused(&self) -> bool {
        self.paused.load(Ordering::Relaxed)
    }

    pub fn is_unlocked(&self) -> bool {
        !self.is_paused()
    }

    /// Whether the tap and worker should act on this gesture. While paused only starts are refused.
    pub fn admits(&self, gesture: Gesture) -> bool {
        !gesture.starts_input() || self.is_unlocked()
    }

    pub fn set_dictate(&self, key: Option<DictateKey>) {
        self.dictate
            .store(DictateKey::to_raw(key), Ordering::Relaxed);
    }

    pub fn dictate(&self) -> Option<DictateKey> {
        DictateKey::from_raw(self.dictate.load(Ordering::Relaxed))
    }

    pub fn set(&self, keys: TalkKeys) {
        self.keys.store(keys.to_raw(), Ordering::Relaxed);
    }

    pub fn keys(&self) -> TalkKeys {
        TalkKeys::from_raw(self.keys.load(Ordering::Relaxed))
    }
}

/// Everything remembered between two key events. Single-threaded by construction: only the tap
/// callback owns one, so plain fields are enough.
#[derive(Default)]
pub struct Chord {
    keys: Option<TalkKeys>,
    talking: bool,
    /// Whether Command was already down at the last Command event, so a repeat is not a press.
    command_down: bool,
}

impl Chord {
    /// Apply the person's current choice. Returns a release when the choice changes while the
    /// old key is held, so the microphone is not left open by a key that no longer counts.
    pub fn reconfigure(&mut self, keys: TalkKeys) -> Option<Gesture> {
        if self.keys == Some(keys) {
            return None;
        }
        let release = self.talking.then_some(Gesture::PushToTalkUp);
        *self = Self {
            keys: Some(keys),
            ..Self::default()
        };
        release
    }

    /// One flags-changed event. `keycode` names the key that changed; `flags` is the full state.
    pub fn on_flags(&mut self, keycode: i64, flags: u64) -> Option<Gesture> {
        let [talk, command] = self.keys?.modifiers();
        if keycode == talk.keycode {
            let down = is_down(flags, talk);
            return match (down, self.talking) {
                (true, false) => {
                    self.talking = true;
                    Some(Gesture::PushToTalkDown)
                }
                (false, true) => {
                    self.talking = false;
                    Some(Gesture::PushToTalkUp)
                }
                _ => None,
            };
        }
        if keycode == command.keycode {
            let was_down = std::mem::replace(&mut self.command_down, is_down(flags, command));
            // Only the press edge counts, and only while the talk key is held.
            if self.command_down && !was_down && self.talking {
                return Some(Gesture::HandsFreeToggle);
            }
        }
        None
    }
}

#[cfg(test)]
#[path = "chord_tests.rs"]
mod tests;
