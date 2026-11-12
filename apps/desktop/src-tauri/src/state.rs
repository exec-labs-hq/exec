//! The session state machine — single source of truth for every window.
//!
//! Why: the overlay and console render whatever this broadcasts; they hold zero
//! logic. If a webview dies, this state - and any active voice capture -
//! survives untouched.
//! How it fits: the Voice Input Host bridge (`voice_input/bridge.rs`) drives transitions
//! from host snapshots → publishes the `AppState` snapshot on a
//! `tokio::sync::watch` channel → `ipc.rs` mirrors every change to all
//! webviews as a `state:changed` event; `main.rs` moves windows to match.
//!
//! Plain English: this file is a list of named "situations" the app can be in
//! (idle, listening, thinking, …) plus one small struct that says which
//! situation is current. One background task watches a mailbox for changes and
//! forwards each one to the windows. Nothing here touches audio or the network.

use serde::{Deserialize, Serialize};

// --- interaction mode -------------------------------------------------------

/// Which of the two summon gestures started this session.
/// The voice keys always start push-to-talk. Hands-free is started only by click-based
/// surfaces (the in-app voice button and the tray), which cannot be held.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    /// Mode 1 — hold to talk, release to send. Half-duplex, one exchange.
    PushToTalk,
    /// Mode 2 - hands-free conversation with barge-in, started by a click.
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
    /// Legacy warming state kept for the UI contract.
    /// Kept for the UI contract (ui/shared/events.ts mirrors it), but the
    /// Voice Input Host never broadcasts it - capture reports as `PttCapture`.
    Listening,
    /// Mode 1 capture: realtime mic capture until the user releases the voice keys (S3).
    PttCapture,
    /// Mode 1 held with nothing said yet: holding on in silence locks hands-free (S3).
    PttArming,
    /// Mode 2 locked: duplex loop, VAD endpoints turns, barge-in armed (S4/S5).
    HandsfreeLocked,
    /// A spoken call is up and nobody is talking: the microphone is closed (or muted) and Exec is
    /// not answering. Keeps the call on screen between turns.
    OnCall,
    /// Waiting on the LLM; shimmer in the pill (S6).
    Thinking,
    /// Realtime audio output; periwinkle glow (S5-lite).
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
/// (tool logs and task updates) flows as separate events; this is just "who has
/// the floor right now".
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppState {
    /// Current FSM situation.
    pub state: SessionState,
    /// Set while a voice session is active; `None` when idle.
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
