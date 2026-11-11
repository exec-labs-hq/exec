//! Modifier-only voice-key source.
//!
//! Why: Exec uses a pair of physical right-hand modifiers held together (right Option and right
//! Command by default). Normal shortcut plugins cannot register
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
pub mod fn_key;
mod taps;

pub(crate) use admission::VoiceKeyTracker;
pub use chord::{HotkeyConfig, TalkKeys};
pub use fn_key::spawn_fn_key_listener;
pub(crate) use taps::DoubleTap;
