//! Modifier-only voice-key source.
//!
//! Why: Exec uses physical modifier keys, including right Option by itself and
//! right Option + right Command. Normal shortcut plugins cannot register
//! modifier-only hotkeys or distinguish left/right reliably, so the app uses a
//! listen-only OS event tap.
//! How it fits: OS modifier-flag stream → `fn_key` CGEventTap thread →
//! semantic callbacks → main.rs's voice-key ceremony → `VoiceInputBridge`.
//!
//! Plain English: this folder holds the watcher for right Option, right
//! Command, and Escape. It runs on its own background thread and tells main.rs
//! which voice gesture happened.

pub mod fn_key;

pub use fn_key::spawn_fn_key_listener;
