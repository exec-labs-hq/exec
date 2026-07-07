//! Summon-key sources beyond the standard global-shortcut plugin.
//!
//! Why: ⌥Space does not work on every machine (the original "hotkey does
//! nothing" report — other utilities or layouts can swallow the chord), so
//! the app offers a second, independent way in: the macOS fn (Globe) key.
//! The fn key is unreachable through any shortcut plugin because it is a raw
//! modifier FLAG, not a key chord — it needs its own OS-level listener.
//! How it fits: OS modifier-flag stream → `fn_key` CGEventTap thread →
//! press/release callbacks → main.rs's shared hold ceremony (the same
//! `HoldTracker` the accelerator handler uses) → `SidecarBridge`.
//!
//! Plain English: this folder holds the watcher for the fn (🌐) key. It runs
//! on its own background thread, tells main.rs "fn went down" / "fn came
//! up", and main.rs treats those exactly like the accelerator's press and
//! release — same tap-vs-hold stopwatch, same session commands.

pub mod fn_key;

pub use fn_key::spawn_fn_key_listener;
