//! THE IPC contract (report §9): every event the Rust core emits to the
//! webviews, with its exact name and payload shape.
//!
//! Why: this is the seam between core and UI. `ui/shared/events.ts` mirrors
//! this file field-for-field; if the two drift, windows render garbage
//! silently. Change both sides in the same commit, never one.
//! How it fits: native hosts (Voice Input Host + Harness Host) → `emit_all()` →
//! every window's typed Tauri event client. Commands flow the other
//! way as `invoke`s handled in main.rs.
//!
//! Plain English: think of this as the app's radio station schedule. The core
//! broadcasts small named messages ("state changed", "a task changed"); every
//! window tunes in and redraws. This file just pins down
//! the message names and what each one carries — no logic lives here.

use crate::event_sink::EventScope;
use crate::tauri_capabilities::TauriEventSink;
use serde::{Deserialize, Serialize};

// --- event names -------------------------------------------------------------
// Literal strings, matched exactly by ui/shared/events.ts. Constants exist so
// Rust call sites can't typo a name the UI is listening for.
// Separator is ':' not '.': tauri v2 validates event names and aborts with
// `IllegalEventName` on anything outside [a-zA-Z0-9-/:_] — dots are forbidden.

/// FSM transition. Payload: [`crate::state::AppState`] (state, mode, session_id).
/// Emitted on every transition; windows re-render their whole face from it.
pub const EV_STATE_CHANGED: &str = "state:changed";
/// Engine-confirmed microphone privacy state, mirrored from Voice Input Host snapshots.
pub const EV_VOICE_MUTED: &str = "voice:muted";
/// The person kept talking after letting go of the talk keys, so it was not heard (empty payload).
pub const EV_VOICE_UNHEARD: &str = "voice:unheard";
/// The wake phrase was heard while no call or key press had the microphone (empty payload).
pub const EV_VOICE_WAKE: &str = "voice:wake";
/// Whether the wake phrase is being listened for (payload: `{ state }`, see `voice_input::wake`).
pub const EV_VOICE_WAKE_STATUS: &str = "voice:wake_status";
/// Mic level for the waveform, batched to 30 Hz so the webview isn't flooded.
pub const EV_AUDIO_LEVEL: &str = "audio:level";
/// Something broke; the pill becomes the error dialog (S8).
pub const EV_ERROR: &str = "error";
/// macOS permission grants changed; console badges re-check.
pub const EV_PERMS_CHANGED: &str = "perms:changed";
/// Steer the console's content pane to a route (payload: [`ConsoleNavigate`]).
/// Emitted by the `open_exec_console` command when a caller passes a `page` — the console
/// webview lives for the whole app, so deep links ride events, not URLs.
pub const EV_CONSOLE_NAVIGATE: &str = "console:navigate";
/// Session store changed (empty payload); console should refetch its list.
/// Reserved for a non-coding voice-session list. Harness Host restoration uses
/// its ledger endpoint, so nothing emits this event today.
#[allow(dead_code)]
pub const EV_SESSION_LIST_UPDATED: &str = "session:list_updated";
/// Final user speech, emitted after Voice Input Host completes transcription.
pub const EV_VOICE_TRANSCRIPT: &str = "voice:transcript";
/// A lesson line asked for with `voice_narrate` became audible, ended, or never happened.
pub const EV_VOICE_NARRATION: &str = "voice:narration";
/// The voice model called a function the Console owns (switch project, choose agent, open a screen...).
pub const EV_VOICE_TOOL_CALL: &str = "voice:tool_call";
/// Streaming live user or assistant caption delta during a voice call.
pub const EV_VOICE_CAPTION: &str = "voice:caption";
/// Final dictated phrase captured on the onboarding dictation step.
pub const EV_DICTATION_ONBOARDING: &str = "dictation:onboarding";
/// Native service rejected a near-expiry Clerk token and requests a fresh one.
pub const EV_AUTH_REFRESH_REQUIRED: &str = "auth:refresh-required";
pub const EV_AUTH_OAUTH_CALLBACK: &str = "auth:oauth-callback";
pub const EV_AUTH_SESSION_CHANGED: &str = "auth:session-changed";

#[derive(Debug, Clone, Serialize)]
pub struct VoiceMuted {
    pub muted: bool,
}

// --- payload structs -----------------------------------------------------------
// One struct per event. `state:changed` reuses `crate::state::AppState`;
// empty-payload events (console:ready, session:list_updated) must emit
// `serde_json::json!({})` — NOT `()`, which serializes to `null` and breaks
// the TS `EmptyPayload` ({}) shape in ui/shared/events.ts.

/// `audio:level` — waveform fuel. `peaks` is capped at 16 bands: enough bars
/// for the pill's width, small enough to ship 30×/sec without cost.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AudioLevel {
    /// Overall loudness 0.0–1.0; drives the pill's breathing glow.
    pub rms: f32,
    /// Per-band peaks (≤16 entries) for the bar waveform.
    pub peaks: Vec<f32>,
}

/// `error` — the pill IS the error dialog, so this carries display-ready info.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ErrorEvent {
    /// Machine category ("mic_denied", "llm_timeout", …) for icon/deeplink choice.
    pub kind: String,
    /// Human-readable, already user-facing — UI shows it verbatim.
    pub message: String,
    /// Optional "Fix it" target (e.g. System Settings pane); omitted when N/A.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fix_deeplink: Option<String>,
    /// True = self-heals (retry/backoff shown); false = needs the user.
    pub transient: bool,
}

/// `console:navigate` — route the console's content pane should show. Values are the
/// console's own route keys (ui/app/console `navigate`): "live", "skills",
/// "voice", "perms", "settings", "profile", or "session:<id>" (coerced to
/// "live" until the stored-session console commands land).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConsoleNavigate {
    /// Target route key.
    pub page: String,
}

// --- emit helper ---------------------------------------------------------------

/// Broadcast one event to every window. The single choke point for core → UI
/// traffic: all windows get all events (each ignores what it doesn't render),
/// so UI subscription stays uniform and nothing depends on window lifetimes.
/// Failures are logged, never fatal — a dead webview must not kill a task.
pub fn emit_all(app: &tauri::AppHandle, event: &str, payload: impl Serialize + Clone) {
    crate::event_sink::emit(
        &TauriEventSink::new(app.clone()),
        EventScope::Everyone,
        event,
        payload,
    );
}
