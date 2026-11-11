//! The voice-key gesture machine: modifier flag events in, push-to-talk gestures out.
//!
//! Why: the tap callback in `fn_key.rs` runs on the OS input path and is `unsafe extern "C"`.
//! Every decision about WHICH gesture a key event means lives here instead, as plain safe code
//! with no OS types, so it can be tested on any host and the callback stays a thin adapter.
//! How it fits: `fn_key` tap callback -> [`Chord::on_flags`] -> [`Gesture`] -> bounded queue.
//!
//! Plain English: the person picks two right-hand modifiers to hold together while talking.
//! Both down starts push-to-talk; letting go of either one ends it. This file knows the keys;
//! it never talks to the operating system.

use std::sync::atomic::{AtomicU8, Ordering};

use serde::{Deserialize, Serialize};

/// The two modifiers a person holds together to talk. Right-hand only: the left-hand ones are
/// used by ordinary typing shortcuts, so a hold on them would fire while someone types. A pair,
/// not one key, so brushing a single modifier never opens the microphone.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TalkKeys {
    #[default]
    OptionCommand,
    OptionControl,
    CommandControl,
}

/// What the tap observed, in the vocabulary the product cares about.
///
/// A plain `Copy` enum on purpose: it crosses a thread boundary from a context where
/// allocation is not acceptable.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Gesture {
    PushToTalkDown,
    PushToTalkUp,
    Escape,
}

/// One physical modifier, described by the three numbers macOS reports for it.
#[derive(Clone, Copy)]
struct Modifier {
    /// Virtual keycode carried by the flags-changed event for this exact key.
    keycode: i64,
    /// Set while ANY key of this kind (left or right) is down.
    aggregate: u64,
    /// Device-dependent bit for THIS physical key, so a held left key cannot hide a release.
    device: u64,
    /// Device-dependent bits for both keys of this kind.
    family_devices: u64,
}

const RIGHT_OPTION: Modifier = Modifier {
    keycode: 61,
    aggregate: 0x0008_0000,
    device: 0x0000_0040,
    family_devices: 0x0000_0020 | 0x0000_0040,
};
const RIGHT_COMMAND: Modifier = Modifier {
    keycode: 54,
    aggregate: 0x0010_0000,
    device: 0x0000_0010,
    family_devices: 0x0000_0008 | 0x0000_0010,
};
const RIGHT_CONTROL: Modifier = Modifier {
    keycode: 62,
    aggregate: 0x0004_0000,
    device: 0x0000_2000,
    family_devices: 0x0000_0001 | 0x0000_2000,
};

impl TalkKeys {
    const ALL: [Self; 3] = [
        Self::OptionCommand,
        Self::OptionControl,
        Self::CommandControl,
    ];

    fn modifiers(self) -> [Modifier; 2] {
        match self {
            Self::OptionCommand => [RIGHT_OPTION, RIGHT_COMMAND],
            Self::OptionControl => [RIGHT_OPTION, RIGHT_CONTROL],
            Self::CommandControl => [RIGHT_COMMAND, RIGHT_CONTROL],
        }
    }

    /// Spoken name used in logs.
    pub fn label(self) -> &'static str {
        match self {
            Self::OptionCommand => "right Option + right Command",
            Self::OptionControl => "right Option + right Control",
            Self::CommandControl => "right Command + right Control",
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
fn is_down(flags: u64, key: Modifier) -> bool {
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
}

impl HotkeyConfig {
    pub fn new(keys: TalkKeys) -> Self {
        Self {
            keys: AtomicU8::new(keys.to_raw()),
        }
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
}

impl Chord {
    /// Apply the person's current choice. Returns a release when the choice changes while the
    /// old keys are held, so the microphone is not left open by keys that no longer count.
    pub fn reconfigure(&mut self, keys: TalkKeys) -> Option<Gesture> {
        if self.keys == Some(keys) {
            return None;
        }
        let release = self.talking.then_some(Gesture::PushToTalkUp);
        *self = Self {
            keys: Some(keys),
            talking: false,
        };
        release
    }

    /// One flags-changed event. `keycode` names the key that changed; `flags` is the full state,
    /// so both keys are read from the same event and can never disagree.
    pub fn on_flags(&mut self, keycode: i64, flags: u64) -> Option<Gesture> {
        let [first, second] = self.keys?.modifiers();
        if keycode != first.keycode && keycode != second.keycode {
            return None;
        }
        let both_down = is_down(flags, first) && is_down(flags, second);
        match (both_down, self.talking) {
            (true, false) => {
                self.talking = true;
                Some(Gesture::PushToTalkDown)
            }
            (false, true) => {
                self.talking = false;
                Some(Gesture::PushToTalkUp)
            }
            _ => None,
        }
    }
}

#[cfg(test)]
#[path = "chord_tests.rs"]
mod tests;
