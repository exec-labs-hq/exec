//! Sidecar module — host side of the TS-core sidecar (protocol + bridge).
//!
//! Why: the desktop app's ONLY brain is the real TS core (`src/` in the repo
//! root), driven as a child "sidecar" process over NDJSON pipes. This module
//! holds everything about that seam: `protocol` is the message dictionary
//! both sides share, and `bridge` is the process manager that spawns the
//! sidecar, pumps its pipes, and translates its messages into the app's
//! existing events. Without it the app is windows with nothing behind them.
//! How it fits: `main.rs` (hotkey/tray/UI intents) → `bridge` command methods
//! → sidecar process stdin; sidecar stdout → `bridge` reader thread →
//! `protocol` decode → `AppState` watch board + webview events (`ipc.rs`).
//!
//! Plain English: think of the sidecar as a separate helper program that does
//! the actual listening and thinking. `protocol` is the phrase book the two
//! programs share so they never misunderstand each other; `bridge` is the
//! handler that starts the helper, passes notes back and forth, and shuts it
//! down cleanly when the app quits. If the helper won't start, the app still
//! opens and shows the reason on the pill (`main.rs::boot_failed`).

pub mod bridge;
// The protocol module mirrors the FULL sidecar contract (every snapshot
// field, every enum), including fields the host doesn't consume yet — the
// mirror must stay complete so drift is caught at the seam, hence the allow.
#[allow(dead_code)]
pub mod protocol;
