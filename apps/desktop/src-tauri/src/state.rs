//! The session state machine — single source of truth for every window.
//!
//! Why: the overlay/hub/toast render whatever this broadcasts; they hold zero
//! logic (report §8). If a webview dies, this state — and any running task —
//! survives untouched.
//! How it fits: the sidecar bridge (`sidecar/bridge.rs`) drives transitions
//! from the TS core's snapshots → publishes the `AppState` snapshot on a
//! `tokio::sync::watch` channel → `ipc.rs` mirrors every change to all
//! webviews as a `state:changed` event; `main.rs` moves windows to match.
//!
//! Plain English: this file is a list of named "situations" the app can be in
//! (idle, listening, thinking, …) plus one small struct that says which
//! situation is current. One background task watches a mailbox for changes and
//! forwards each one to the windows. Nothing here touches audio or the network.

use serde::{Deserialize, Serialize};

// --- interaction mode -------------------------------------------------------

/// Which of the two summon gestures started this session (report §1).
/// Mode is decided at the hotkey: released <400 ms = tap-toggle, held = locked.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    /// Mode 1 — tap to start, tap to send. Half-duplex, one exchange.
    PushToTalk,
    /// Mode 2 — held ≥400 ms; full-duplex conversation with barge-in.
    HandsFree,
}

// --- FSM states (report §8) -------------------------------------------------

/// Every situation the core can be in. The overlay maps these 1:1 to its
/// visual states S0–S9 (report §6); the mapping lives in the UI, not here.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionState {
    /// Daemon warm, nothing in flight. Overlay hidden (S0/S1).
    Idle,
    /// Hotkey down, mode not yet decided (<400 ms window). Overlay waking (S2).
    /// Kept for the UI contract (ui/shared/events.ts mirrors it), but the
    /// sidecar board never broadcasts it — capture reports as `PttCapture`.
    Listening,
    /// Mode 1 capture: streaming STT until the user taps send (S3).
    PttCapture,
    /// Mode 2 locked: duplex loop, VAD endpoints turns, barge-in armed (S4/S5).
    HandsfreeLocked,
    /// Waiting on the LLM; shimmer in the pill (S6).
    Thinking,
    /// TTS streaming out; periwinkle glow, caption streams (S5-lite).
    Speaking,
    /// Executing tool calls; amber glow, tool rows, HITL gates (S7).
    Acting,
    /// User backgrounded an in-flight task; overlay gone, work continues (Flow D).
    Background,
    /// Something broke; the pill IS the error dialog (S8). `Error` events carry detail.
    Error,
}

// --- broadcast snapshot ------------------------------------------------------

/// The one struct every window subscribes to. Kept tiny on purpose: heavy data
/// (transcripts, tool logs) flows as separate events; this is just "who has
/// the floor right now".
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppState {
    /// Current FSM situation.
    pub state: SessionState,
    /// Set once the 400 ms hold timer resolves; `None` while undecided or idle.
    pub mode: Option<Mode>,
    /// Stable id linking events/windows to one conversation in the session store.
    pub session_id: Option<String>,
}

impl AppState {
    /// The boot state: warm and invisible.
    pub fn idle() -> Self {
        Self {
            state: SessionState::Idle,
            mode: None,
            session_id: None,
        }
    }
}
