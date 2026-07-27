//! THE IPC contract (report §9): every event the Rust core emits to the
//! webviews, with its exact name and payload shape.
//!
//! Why: this is the seam between core and UI. `ui/shared/events.ts` mirrors
//! this file field-for-field; if the two drift, windows render garbage
//! silently. Change both sides in the same commit, never one.
//! How it fits: core (the sidecar bridge + state board) → `emit_all()` →
//! every window's `listen()` in `ui/shared/ipc.ts`. Commands flow the other
//! way as `invoke`s handled in main.rs.
//!
//! Plain English: think of this as the app's radio station schedule. The core
//! broadcasts small named messages ("state changed", "here's a chunk of
//! transcript"); every window tunes in and redraws. This file just pins down
//! the message names and what each one carries — no logic lives here.

use serde::{Deserialize, Serialize};
use tauri::Emitter;

// --- event names -------------------------------------------------------------
// Literal strings, matched exactly by ui/shared/events.ts. Constants exist so
// Rust call sites can't typo a name the UI is listening for.
// Separator is ':' not '.': tauri v2 validates event names and aborts with
// `IllegalEventName` on anything outside [a-zA-Z0-9-/:_] — dots are forbidden.

/// FSM transition. Payload: [`crate::state::AppState`] (state, mode, session_id).
/// Emitted on every transition; windows re-render their whole face from it.
pub const EV_STATE_CHANGED: &str = "state:changed";
/// Mic level for the waveform, batched to 30 Hz so the webview isn't flooded.
pub const EV_AUDIO_LEVEL: &str = "audio:level";
/// Streaming speech-to-text hypothesis; overwrites the previous partial.
pub const EV_STT_PARTIAL: &str = "stt:partial";
/// Final transcript for one utterance; the partial it replaces is discarded.
/// RESERVED: the TS core exposes no final-transcript moment (the finished
/// utterance rides its snapshots), so nothing emits this today — the name
/// stays pinned because ui/shared/events.ts mirrors it.
#[allow(dead_code)]
pub const EV_STT_FINAL: &str = "stt:final";
/// One LLM output token/chunk; UI appends to the streaming caption.
pub const EV_AGENT_TOKEN: &str = "agent:token";
/// Tool-call progress row. Same `id` re-emitted as status moves
/// running → ok/error, so the UI updates one row in place.
pub const EV_AGENT_TOOL: &str = "agent:tool";
/// Human-in-the-loop gate: agent is paused until `approve(id, allow)` arrives.
pub const EV_AGENT_APPROVAL_NEEDED: &str = "agent:approval_needed";
/// TTS audio just started playing (empty payload); overlay shows the glow.
pub const EV_TTS_PLAYING: &str = "tts:playing";
/// Barge-in flush finished (empty payload); safe to show the mic as live again.
pub const EV_TTS_FLUSHED: &str = "tts:flushed";
/// Something broke; the pill becomes the error dialog (S8).
pub const EV_ERROR: &str = "error";
/// macOS permission grants changed; onboarding + console badges re-check.
pub const EV_PERMS_CHANGED: &str = "perms:changed";
/// Voice modifier keys changed held-state (payload: [`VoiceKeys`]). Emitted only
/// while onboarding is visible so the wizard can light each keycap as it's
/// physically pressed (one by one). Carries no gesture meaning.
pub const EV_VOICEKEYS_CHANGED: &str = "voicekeys:changed";
/// Wipe the accumulated conversation views (empty payload). Emitted when
/// onboarding finishes so the console's event-mirror transcript drops the practice
/// exchange (the core session is reset in lockstep). UI-clear signal only.
pub const EV_SESSION_RESET: &str = "session:reset";
/// Steer the console's content pane to a route (payload: [`ConsoleNavigate`]).
/// Emitted by the `open_exec_console` command when a caller passes a `page` — the console
/// webview lives for the whole app, so deep links ride events, not URLs.
pub const EV_CONSOLE_NAVIGATE: &str = "console:navigate";
/// Session store changed (empty payload); console should refetch its list.
/// RESERVED: one sidecar process = one live VoxSession, so there is no
/// session store yet and nothing emits this — the name stays pinned because
/// ui/shared/events.ts mirrors it (future stored-session work).
#[allow(dead_code)]
pub const EV_SESSION_LIST_UPDATED: &str = "session:list_updated";
/// A backgrounded task progressed/finished; toast + console row update.
pub const EV_TASK_UPDATED: &str = "task:updated";

// --- payload enums -----------------------------------------------------------

/// Lifecycle of one tool row in the overlay ("running" spinner → check/cross).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolStatus {
    /// Tool call in flight; row shows a spinner and live elapsed time.
    Running,
    /// Finished successfully; row settles with a check.
    Ok,
    /// Failed; row turns red and the summary carries the reason.
    Error,
}

/// How dangerous an approval-gated action is; drives gate styling and whether
/// voice-only "yes" is accepted (high risk requires a click, report §7).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Risk {
    /// Read-only or trivially reversible.
    Low,
    /// Mutates local state; undoable with effort.
    Medium,
    /// Destructive or external (send, delete, pay); needs explicit click.
    High,
}

// --- payload structs -----------------------------------------------------------
// One struct per event. `state:changed` reuses `crate::state::AppState`;
// empty-payload events (tts:*, console:ready, session:list_updated) must emit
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

/// `stt:partial` and `stt:final` — a chunk of recognized speech.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SttText {
    /// The transcript text (whole hypothesis for partials, whole utterance for finals).
    pub text: String,
}

/// `agent:token` — one streamed LLM chunk; UI concatenates in arrival order.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentToken {
    /// Which conversation this chunk belongs to. Never empty — every turn
    /// pipeline runs under a session id. Consumers MUST filter on it: a
    /// backgrounded turn (Flow D) keeps streaming after a new foreground
    /// session takes the board, and an unfiltered append would interleave
    /// two conversations in one caption.
    pub session_id: String,
    /// Raw token text, whitespace included.
    pub text: String,
}

/// `agent:tool` — one tool step. Re-emitted with the same `id` as it progresses.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentTool {
    /// Which conversation this step belongs to. Never empty; same filtering
    /// contract as [`AgentToken::session_id`] — a backgrounded turn's rows
    /// must not land in the new foreground session's tool theatre (Flow D).
    pub session_id: String,
    /// Stable per-call id; the UI keys its row on this to update in place.
    pub id: String,
    /// Tool name as the agent knows it (e.g. `read_file`).
    pub name: String,
    /// One human line of what this call is doing ("Reading src/main.rs").
    pub summary: String,
    /// Settled tool output for expandable execution rows, clipped by the
    /// bridge to keep event payloads bounded. Absent while running.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<String>,
    /// running → ok | error.
    pub status: ToolStatus,
    /// Wall time so far (running) or total (ok/error); UI shows it live.
    pub elapsed_ms: u64,
}

/// `agent:approval_needed` — HITL gate. Agent blocks until `approve(id, allow)`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApprovalNeeded {
    /// Echoed back verbatim in the `approve` command to resolve this gate.
    pub id: String,
    /// Plain-language statement of the pending action.
    pub description: String,
    /// Drives gate UI severity; high risk disables voice-only approval.
    pub risk: Risk,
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

/// `perms:changed` — snapshot of the three macOS grants the app needs. All
/// three are observed (context/focused_app.rs). `None` (JSON `null`) = the OS
/// hasn't decided yet — mic before its first prompt — which renderers paint as
/// pending ("…"), never as denied.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PermsChanged {
    /// Microphone (TCC via AVFoundation authorization status); `None` =
    /// notDetermined (the mic prompt fires when execd first captures).
    pub mic: Option<bool>,
    /// Accessibility granted (needed for focused-app watching / typing).
    pub accessibility: bool,
    /// Screen recording granted; `None` only before the first poll answers.
    pub screen: Option<bool>,
}

/// `voicekeys:changed` — the live held-state of the two voice modifier keys, so
/// the onboarding keycaps can light one-by-one as they're pressed. Not a
/// gesture: `right_command` alone never means anything; the wizard reads both.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VoiceKeys {
    /// right Option currently held down.
    pub right_option: bool,
    /// right Command currently held down.
    pub right_command: bool,
}

/// `console:navigate` — route the console's content pane should show. Values are the
/// console's own route keys (ui/console/main.tsx `navigate`): "live", "skills",
/// "voice", "perms", "settings", "profile", or "session:<id>" (coerced to
/// "live" until the stored-session console commands land).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConsoleNavigate {
    /// Target route key.
    pub page: String,
}

/// `memory:result` — console search results returned by execm (T14).
pub const EV_MEMORY_RESULT: &str = "memory:result";
/// `memory:item` — full memory node returned by get/create/update/pin.
pub const EV_MEMORY_ITEM: &str = "memory:item";
/// `memory:list` — full memory node page for Exec Console management.
pub const EV_MEMORY_LIST: &str = "memory:list";
/// `memory:stats` — execm resource counters (T15 telemetry).
pub const EV_MEMORY_STATS: &str = "memory:stats";
/// `memory:changed` — the memory engine wrote new data that the Exec Console's Memory
/// page should reflect (node count, kind breakdown, last-write timestamp).
/// Emitted by the sidecar bridge whenever a memory write/forget/import is
/// acknowledged by `execm`. The Exec Console page uses this to refresh without polling.
pub const EV_MEMORY_CHANGED: &str = "memory:changed";

/// Payload for `memory:changed`. Declared for documentation; the sidecar
/// bridge emits the raw JSON payload directly (see bridge.rs).
#[allow(dead_code)]
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MemoryChangedPayload {
    /// Total node count as reported by the last `stats` call.
    pub node_count: u32,
}

/// One compact memory hit for the Exec Console's list view. Field names must mirror
/// `packages/core/src/memory/types.ts#MemorySearchHit`. Declared for
/// documentation; the bridge emits raw JSON payloads from the sidecar.
#[allow(dead_code)]
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MemoryHitPayload {
    pub id: String,
    pub kind: String,
    pub text: String,
    pub summary: Option<String>,
    pub score: f64,
    pub entities: Vec<String>,
    pub tags: Vec<String>,
    pub provenance: std::collections::HashMap<String, String>,
}

/// `task:updated` — background worker progress. Emitted from task snapshot
/// deltas and also when a legacy backgrounded turn finishes off-screen.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaskUpdated {
    /// Which conversation this task belongs to.
    pub session_id: String,
    /// Background task id when available.
    pub task_id: Option<String>,
    /// Coarse status string ("running", "done", "failed") for the toast badge.
    pub status: String,
    /// User-visible worker phase when available.
    pub phase: Option<String>,
    /// One-line human summary of where the task is.
    pub summary: String,
    /// Optional compact detail.
    pub detail: Option<String>,
    /// Worker role, when the task came from routed worker orchestration.
    pub worker_role: Option<String>,
    /// Model provider, when known.
    pub model_provider: Option<String>,
    /// Model id, when known.
    pub model: Option<String>,
    /// Worker tool policy, when known.
    pub tool_policy: Option<String>,
    /// Current merge/recovery state.
    pub merge_state: Option<String>,
    /// Number of memory notes used for the current context.
    pub memory_used_notes: Option<u32>,
}

// --- emit helper ---------------------------------------------------------------

/// Broadcast one event to every window. The single choke point for core → UI
/// traffic: all windows get all events (each ignores what it doesn't render),
/// so UI subscription stays uniform and nothing depends on window lifetimes.
/// Failures are logged, never fatal — a dead webview must not kill a task.
pub fn emit_all(app: &tauri::AppHandle, event: &str, payload: impl Serialize + Clone) {
    if let Err(e) = app.emit(event, payload) {
        // eprintln, not panic: broadcast failure is a UI problem, core keeps running.
        eprintln!("[ipc] emit '{event}' failed: {e}");
    }
}
