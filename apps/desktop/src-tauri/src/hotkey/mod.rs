//! Modifier-only voice-key source.
//!
//! Why: Exec uses one physical Option key held to talk (left by default), with the Command key
//! beside it toggling hands-free. Normal shortcut plugins cannot register
//! modifier-only hotkeys or distinguish left/right reliably, so the app uses a
//! listen-only OS event tap.
//! How it fits: OS modifier-flag stream → `fn_key` CGEventTap thread →
//! semantic callbacks → main.rs's voice-key ceremony → `VoiceInputBridge`.
//!
//! Plain English: this folder holds the watcher for the chosen voice keys and Escape. It runs on its own background thread and tells main.rs
//! which voice gesture happened. `chord` decides what a key press means; `fn_key` is the
//! operating-system adapter around it.

mod admission;
pub mod chord;
mod dictate;
pub mod fn_key;
mod tap_gate;
#[cfg(target_os = "macos")]
mod tap_state;

pub(crate) use admission::{VoiceKeyIntent, VoiceKeyTracker};
pub use chord::{Gesture, HotkeyConfig, TalkKeys};
pub use dictate::DictateKey;
pub use fn_key::spawn_fn_key_listener;
pub(crate) use tap_gate::note_input_monitoring;
