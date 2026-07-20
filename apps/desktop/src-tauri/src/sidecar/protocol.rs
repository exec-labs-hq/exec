//! Sidecar protocol v1 — host side of the NDJSON seam to the TS core sidecar.
//!
//! Mirror of `packages/core/src/sidecar/protocol.ts`; the two files
//! must stay in lockstep and the TS file is the single source of truth.
//! The host spawns the sidecar (a headless Node process wrapping VoxSession)
//! and talks to it over pipes: one JSON object per line, host → sidecar on
//! stdin ([`HostToSidecar`]), sidecar → host on stdout ([`SidecarToHost`]).
//! The sidecar's stdout carries protocol ONLY; its diagnostics arrive on
//! stderr and should be forwarded to the host's log. Data flow:
//! `hotkey/UI intent → encode_host_msg → sidecar stdin` and
//! `sidecar stdout line → decode_sidecar_line → AppState / webview events`.
//!
//! Handshake: the host writes `hello{v}` as its first line; the sidecar
//! answers `ready{...}` once its stack is up, or `fatal{message}` and exits
//! (version mismatch, unrecoverable boot failure). Every message carries the
//! discriminant key `t` (matching `#[serde(tag = "t")]` below).
//!
//! Plain English: this file is just the dictionary of messages the desktop
//! app and the brain-process exchange, plus two helpers that turn a message
//! into a line of text and a line of text back into a message. No threads,
//! no buffers, no state — the process-management code that owns the pipes
//! lives elsewhere and merely uses these definitions so both sides always
//! agree on spelling.

// serde derives generate the JSON (de)serialization code at compile time;
// `Serialize`/`Deserialize` below mean "this type can become JSON / be read
// from JSON" — no hand-written parsing anywhere in this file.
use serde::{Deserialize, Serialize};

// --- protocol constants ------------------------------------------------------

/// Protocol version this module speaks; sent in `hello`, echoed in `ready`.
/// Bump on any breaking change to a message shape (keep in lockstep with
/// `PROTOCOL_VERSION` in `src/sidecar/protocol.ts`).
pub const PROTOCOL_VERSION: u32 = 4;

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct SecretString(pub String);
impl std::fmt::Debug for SecretString {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("<redacted>")
    }
}

// --- host → sidecar messages ---------------------------------------------------

/// Every NDJSON message the host may write to the sidecar's stdin.
/// Each variant documents when the host sends it and what the sidecar must do.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "t", rename_all = "snake_case")]
pub enum HostToSidecar {
    /// The host's FIRST line after spawning the sidecar. `v` is the protocol
    /// version the host speaks; the sidecar answers `ready` on match or
    /// `fatal` + exit on mismatch.
    Hello {
        /// Host's protocol version (send [`PROTOCOL_VERSION`]).
        v: u32,
    },
    /// Current short-lived Vox bearer credential; never persisted by sidecar.
    AuthSession {
        access_token: SecretString,
        expires_at: i64,
        generation: u64,
    },
    /// Clear all sidecar Vox account credentials immediately.
    AuthCleared,
    /// Legacy toggle command used by tray/UI buttons. Physical hotkeys use
    /// `ptt_start` / `ptt_stop`.
    TalkKey,
    /// Physical push-to-talk key went down. Sidecar opens capture immediately.
    PttStart,
    /// Physical push-to-talk key came up. Sidecar finalizes capture and sends.
    PttStop,
    /// The user pressed the hands-free chord. Sidecar keeps the mic
    /// open and runs turns on voice-activity detection until `lock_stop`.
    LockStart,
    /// Leave hands-free lock; sidecar returns to idle push-to-talk behavior.
    LockStop,
    /// Toggle "practice" mode. While `on`, the sidecar still captures audio and
    /// runs the full FSM (so the onboarding tutorials' waveform + state edges
    /// work), but NEVER dispatches the agent turn — no LLM, no TTS, no tools.
    /// The host sets this true for gestures performed inside the onboarding
    /// wizard (see `apply_overlay_for_state`'s onboarding guard) and false for
    /// every normal gesture, so onboarding can teach the gesture without the
    /// agent talking or acting in the background.
    SetPractice {
        /// true = suppress agent turns; false = normal (agent runs).
        on: bool,
    },
    /// Wipe the session to a clean slate — LLM context, transcript, history, and
    /// the in-flight turn. The host sends this when the onboarding wizard
    /// finishes so the practice exchange (real text-only turns run on this same
    /// session) leaves no trace in the user's real Live session.
    ResetSession,
    /// The user spoke/acted over vox's speech. Sidecar flushes TTS playback
    /// immediately and reopens listening. Unlike `interrupt`, the running
    /// turn keeps going.
    BargeIn,
    /// The user typed a message in the host UI instead of speaking. Sidecar
    /// runs it as a full turn (ignored while a turn is already running —
    /// the snapshot `state` tells the host when input is gated).
    SendText {
        /// The user's typed utterance, verbatim.
        text: String,
    },
    /// Switch the brain model to a provider-compatible performance tier.
    SetModelProfile {
        /// One of `fast`, `balanced`, or `powerful`.
        profile: String,
    },
    /// Hub-only memory query. Kept separate from `send_text` so page loads and
    /// maintenance calls can never be interpreted as user prompts.
    MemorySearch {
        /// Free-text query typed in the Memory Hub search box.
        query: String,
        /// Optional MemoryKind filter ('fact', 'episode', etc.).
        kind: Option<String>,
    },
    /// Hub-only full memory node lookup by id.
    MemoryGet {
        /// Memory node id to fetch.
        id: String,
    },
    /// Hub-only list of full memory nodes for management views.
    MemoryList {
        /// Optional filter object matching the voxm SearchFilters shape.
        filters: Option<serde_json::Value>,
        /// Optional bounded page size.
        limit: Option<u32>,
        /// Optional cursor returned by the previous list call.
        cursor: Option<String>,
    },
    /// Hub-only create of a local memory node.
    MemoryCreate {
        /// New node payload matching voxm NewMemoryNode.
        node: serde_json::Value,
        /// Optional graph edges.
        edges: Vec<serde_json::Value>,
    },
    /// Hub-only patch of one memory node.
    MemoryUpdate {
        /// Memory node id to patch.
        id: String,
        /// Patch payload matching voxm MemoryPatch.
        patch: serde_json::Value,
    },
    /// Hub-only delete of one memory node.
    MemoryDelete {
        /// Memory node id to delete.
        id: String,
    },
    /// Hub-only pinned marker toggle.
    MemoryPin {
        /// Memory node id to update.
        id: String,
        /// true = pin, false = unpin.
        pinned: bool,
    },
    /// Hub-only delete-by-id against the local memory engine.
    MemoryForget {
        /// Memory node id to remove.
        id: String,
    },
    /// Hub-only resource counter request for the Memory page.
    MemoryGetStats,
    /// Hard stop: abort the running turn, cancel speech, deny any open
    /// permission prompt.
    Interrupt,
    /// The user answered the pending approval prompt (surfaced to the host
    /// via a `permission_request` event / `snapshot.permission`). No-op in
    /// the sidecar when no permission is open.
    Permission {
        /// true = allow the tool to run, false = deny it.
        approved: bool,
    },
    /// The host is closing (quit, or replacing the sidecar). Sidecar stops
    /// voice + session cleanly and exits 0; the host should still kill the
    /// process after a grace period in case it is wedged.
    Shutdown,
}

impl HostToSidecar {
    /// Safe diagnostic label. Never format the complete message: auth variants
    /// contain bearer credentials and text commands may contain user content.
    pub fn safe_label(&self) -> &'static str {
        match self {
            Self::AuthSession { .. } => "auth_session",
            Self::AuthCleared => "auth_cleared",
            Self::Hello { .. } => "hello",
            Self::Shutdown => "shutdown",
            _ => "command",
        }
    }
}

// --- sidecar → host messages ----------------------------------------------------

/// Every NDJSON message the sidecar may write to its stdout.
/// Each variant documents when it arrives and what the host must do.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "t", rename_all = "snake_case")]
pub enum SidecarToHost {
    /// Sent exactly once, after the sidecar's stack booted. The host must
    /// treat the sidecar as live from this point: enable gestures, start
    /// rendering snapshots. Degraded boots still send `ready` — the
    /// `voice_ok` / `engine_ok` flags say what to grey out in the UI.
    Ready {
        /// Sidecar's protocol version (must equal the host's `hello.v`).
        v: u32,
        /// VoxSession's session id — tag webview events with it.
        session_id: String,
        /// false when STT/TTS degraded to no-ops (missing API keys);
        /// typed input still works.
        voice_ok: bool,
        /// false when the voxd audio engine failed to spawn; no mic and no
        /// speech playback, typed input still works.
        engine_ok: bool,
        /// Resolved brain name (e.g. "claude").
        brain: String,
        /// Resolved model id the brain runs.
        model: String,
    },
    /// The full UI view-model, re-sent on EVERY change. The host must
    /// replace its rendered state wholesale — snapshots are self-contained
    /// truth, never deltas, so a dropped line only costs staleness until
    /// the next one arrives.
    Snapshot {
        /// Mirror of `Snapshot` in `src/protocol/client.ts`.
        snapshot: Snapshot,
    },
    /// One canonical kernel event, forwarded live as a turn runs. Used for
    /// token-by-token streaming and tool activity that the coarser snapshot
    /// flow would batch. Ordered by `seq` within a session; the host filters
    /// by `session_id`.
    Event {
        /// Mirror of `CanonicalEvent` in `src/core/events.ts`.
        event: CanonicalEvent,
    },
    /// Mic loudness for the waveform, ~30 Hz while the mic ships frames.
    /// Render-and-forget: no buffering, no acks; silence means no frames.
    /// NOTE: `v` here is the RMS level, not a version — the one field-name
    /// collision in the protocol, kept for brevity on the hottest message.
    Level {
        /// RMS mic level, clamped to 0..1.
        v: f64,
    },
    /// The sidecar cannot continue (version mismatch, boot failure it could
    /// not degrade past, kernel death). Always the LAST line before exit.
    /// The host must show the message verbatim (the pill's error face).
    Fatal {
        /// Human-readable reason; quote it exactly in logs/UI.
        message: String,
    },
    /// Sidecar asks native token authority for one sufficiently valid token.
    AuthTokenRequired {
        min_validity_seconds: i64,
        observed_generation: u64,
    },
}

// --- snapshot view-model (mirror of src/protocol/client.ts) ---------------------

/// Session lifecycle state driving the pill, theme, and key handling.
/// Mirror of `VoxState` in `src/protocol/client.ts` (JSON: lowercase words).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum VoxState {
    /// Nothing happening; mic closed.
    Idle,
    /// Hands-free lock engaged; mic open between turns.
    Locked,
    /// Capturing the user's utterance.
    Listening,
    /// The brain is reasoning, no tool running yet.
    Thinking,
    /// A tool is executing.
    Acting,
    /// Vox is speaking a narration line.
    Narrating,
    /// Blocked on a permission prompt (see `Snapshot::permission`).
    Awaiting,
    /// The session hit an error (see `Snapshot::error`).
    Error,
}

/// Display status of one tool invocation (pending → ok/failed glyph).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ToolStatus {
    /// Tool call announced, result not in yet.
    Pending,
    /// Tool finished successfully.
    Ok,
    /// Tool finished with an error.
    Failed,
}

/// One tool invocation as the UI sees it. Mirror of `ToolLine`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ToolLine {
    /// Stable id for list keying.
    pub id: String,
    /// Tool name (e.g. "Bash").
    pub name: String,
    /// Tool arguments for display; free-form JSON object.
    /// (`serde_json::Value` = "any JSON shape" — deliberately untyped here.)
    pub args: serde_json::Value,
    /// One-line human summary of the call/result.
    pub summary: String,
    /// Raw result payload kept for detail views; any JSON.
    pub raw: serde_json::Value,
    /// pending / ok / failed.
    pub status: ToolStatus,
}

/// A line vox spoke aloud; `divergence` is the faithfulness score
/// (0 = the spoken claim is fully backed by confirmed events).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SpokenLine {
    /// The spoken text.
    pub text: String,
    /// Faithfulness divergence, 0..1 (0 = fully backed).
    pub divergence: f64,
}

/// The in-flight turn: everything accumulated since the user's utterance.
/// Mirror of `CurrentTurn` (JSON field names are camelCase, hence the rename).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CurrentTurn {
    /// Monotonic turn number within the session.
    pub turn_id: u64,
    /// What the user said/typed to start this turn.
    pub utterance: String,
    /// Lines vox has spoken so far this turn.
    pub spoken: Vec<SpokenLine>,
    /// Tool calls so far this turn.
    pub tools: Vec<ToolLine>,
    /// Reasoning fragments streamed by the brain.
    pub reasoning: Vec<String>,
}

/// A pending tool approval shown while the session is `awaiting`; the host
/// answers it with [`HostToSidecar::Permission`]. Mirror of `PermissionView`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PermissionView {
    /// Human description of what the tool wants to do.
    pub action: String,
    /// The exact command/operation awaiting approval.
    pub command: String,
    /// Owning background task, when this gate came from worker execution.
    #[serde(default)]
    pub task_id: Option<String>,
    /// Kernel tool-call id this answer resolves, when known.
    #[serde(default)]
    pub tool_call_id: Option<String>,
    /// Risk class from the approval policy.
    #[serde(default)]
    pub risk: Option<PermissionRisk>,
}

/// Risk class attached to a pending tool approval. Mirror of
/// `PermissionView.risk` in `src/protocol/client.ts`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PermissionRisk {
    /// Reversible/safe action.
    Safe,
    /// Reversible action.
    Reversible,
    /// Destructive action requiring confirmation.
    Destructive,
    /// Irreversible action requiring confirmation.
    Irreversible,
}

/// One completed turn, compressed for the history strip. Mirror of
/// `HistoryItem` (camelCase JSON).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryItem {
    /// Turn number this row summarizes.
    pub turn_id: u64,
    /// The user's utterance for that turn.
    pub utterance: String,
    /// How many tool actions the turn ran.
    pub actions: u32,
    /// One-line outcome summary.
    pub outcome: String,
}

/// Live-host lifecycle state. Mirror of `LiveHostView.state`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LiveHostState {
    /// No active routing or worker context.
    Idle,
    /// The host is classifying the latest utterance.
    Routing,
    /// One or more background tasks are active.
    Working,
    /// The host is speaking.
    Speaking,
}

/// Fast delegation mode from the Live Host.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DelegationMode {
    /// Keep the safe single-worker path.
    SingleWorker,
    /// Future worker-pool planning may split this task.
    MultiWorkerCandidate,
}

/// Simple/complex classification projected to clients.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DelegationView {
    /// Chosen delegation mode.
    pub mode: DelegationMode,
    /// Whether planner latency is expected.
    pub planning_recommended: bool,
    /// Classifier confidence.
    pub confidence: f64,
    /// Internal, compact reasons for diagnostics.
    #[serde(default)]
    pub reasons: Vec<String>,
    /// Short host line explaining planner latency.
    #[serde(default)]
    pub latency_speech: Option<String>,
}

/// Live-host routing state projected to clients. Mirror of `LiveHostView`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveHostView {
    /// Current host state.
    pub state: LiveHostState,
    /// Active task id, if any.
    pub active_task_id: Option<String>,
    /// Most recent host intent.
    pub last_intent: Option<String>,
    /// Most recent short spoken line.
    pub last_spoken: Option<String>,
    /// Fast simple/complex routing state, when present.
    #[serde(default)]
    pub delegation: Option<DelegationView>,
}

impl Default for LiveHostView {
    fn default() -> Self {
        Self {
            state: LiveHostState::Idle,
            active_task_id: None,
            last_intent: None,
            last_spoken: None,
            delegation: None,
        }
    }
}

/// Background task lifecycle state. Mirror of `TaskView.state`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskState {
    /// Waiting for a worker.
    Queued,
    /// Worker is active.
    Running,
    /// Worker is parked on approval.
    WaitingForPermission,
    /// Worker cannot continue without input/external state.
    Blocked,
    /// Worker finished successfully.
    Completed,
    /// User/system cancelled the task.
    Cancelled,
    /// Worker finished unsuccessfully.
    Failed,
}

/// User-visible background task phase. Mirror of `TaskView.phase`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TaskPhase {
    /// Waiting to start.
    Queued,
    /// Planning or reasoning.
    Planning,
    /// Reading/searching.
    Reading,
    /// Editing or executing changes.
    Editing,
    /// Running checks.
    Testing,
    /// Awaiting approval.
    Permission,
    /// Blocked.
    Blocked,
    /// Terminal state.
    Done,
}

/// Source of one background task event. Mirror of `TaskEventView.source`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TaskEventSource {
    /// Live Host originated the event.
    Host,
    /// Worker model/runner originated the event.
    Worker,
    /// Tool execution originated the event.
    Tool,
    /// Permission gate originated the event.
    Permission,
    /// System/runtime originated the event.
    System,
}

/// Worker role used for model/tool routing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkerRole {
    /// Planning worker.
    Planner,
    /// Research/reading worker.
    Researcher,
    /// Code-editing worker.
    Coder,
    /// Review worker.
    Reviewer,
    /// Verification worker.
    Verifier,
    /// Summarization worker.
    Summarizer,
}

/// Worker tool policy.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkerToolPolicy {
    /// Read-only tools.
    ReadOnly,
    /// Write-capable tools.
    Write,
    /// Verification/check tools.
    Verify,
    /// No tools.
    NoTools,
}

/// Model reasoning-effort label.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ReasoningEffort {
    /// Low reasoning budget.
    Low,
    /// Medium reasoning budget.
    Medium,
    /// High reasoning budget.
    High,
}

/// Concrete model/provider assignment for a worker.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerModelView {
    /// Provider id.
    pub provider: String,
    /// Model id.
    pub model: String,
    /// Optional reasoning effort.
    #[serde(default)]
    pub reasoning_effort: Option<ReasoningEffort>,
}

/// One compact lifecycle event from a background task. Mirror of
/// `TaskEventView`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskEventView {
    /// Owning task id.
    pub task_id: String,
    /// Task lifecycle state at this event.
    pub state: TaskState,
    /// User-visible phase at this event.
    pub phase: TaskPhase,
    /// Compact event summary.
    pub summary: String,
    /// Unix timestamp in milliseconds from the TypeScript side.
    pub ts: f64,
    /// Optional compact detail.
    #[serde(default)]
    pub detail: Option<String>,
    /// Optional event source.
    #[serde(default)]
    pub source: Option<TaskEventSource>,
    /// Tool name when tool-related.
    #[serde(default)]
    pub tool_name: Option<String>,
    /// Tool-call id when tool-related.
    #[serde(default)]
    pub tool_call_id: Option<String>,
    /// Verification/check label when known.
    #[serde(default)]
    pub verification: Option<String>,
    /// Risk label when known.
    #[serde(default)]
    pub risk: Option<String>,
}

/// One background worker task as clients see it. Mirror of `TaskView`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskView {
    /// Stable task id.
    pub id: String,
    /// Short task title.
    pub title: String,
    /// Worker instruction.
    pub instruction: String,
    /// Provider/model label.
    pub model: String,
    /// Future worker role.
    #[serde(default)]
    pub worker_role: Option<WorkerRole>,
    /// Concrete provider/model assignment.
    #[serde(default)]
    pub model_assignment: Option<WorkerModelView>,
    /// Tool policy for this worker.
    #[serde(default)]
    pub tool_policy: Option<WorkerToolPolicy>,
    /// Lifecycle state.
    pub state: TaskState,
    /// User-visible phase.
    pub phase: TaskPhase,
    /// Compact current summary.
    pub summary: String,
    /// Optional compact detail.
    #[serde(default)]
    pub detail: Option<String>,
    /// Created timestamp in milliseconds from the TypeScript side.
    pub created_at: f64,
    /// Updated timestamp in milliseconds from the TypeScript side.
    pub updated_at: f64,
    /// Bounded recent event timeline.
    #[serde(default)]
    pub recent_events: Vec<TaskEventView>,
}

/// Durable session workspace metadata, when git isolation exists.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionWorkspaceView {
    /// Session id.
    pub session_id: String,
    /// Repository root.
    pub repo_root: String,
    /// Base branch.
    pub base_branch: String,
    /// User-visible session branch.
    pub session_branch: String,
    /// Session worktree path, hidden from primary UI.
    #[serde(default)]
    pub session_worktree_path: Option<String>,
}

/// Merge/recovery lifecycle state.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MergeState {
    /// Nothing merging.
    Idle,
    /// Applying worker changes.
    Merging,
    /// AI-owned conflict recovery.
    Recovering,
    /// Merge cannot continue.
    Blocked,
    /// Merge complete.
    Done,
}

/// Merge/recovery state shown in product language.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeView {
    /// Current merge state.
    pub state: MergeState,
    /// Active worker id, if any.
    pub active_worker_id: Option<String>,
    /// Compact status.
    pub summary: Option<String>,
    /// Whether the user must do anything.
    pub user_action_required: bool,
}

impl Default for MergeView {
    fn default() -> Self {
        Self {
            state: MergeState::Idle,
            active_worker_id: None,
            summary: None,
            user_action_required: false,
        }
    }
}

/// Memory read/write activity summary.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryActivityView {
    /// Most recent write label.
    pub last_write: Option<String>,
    /// Most recent read label.
    pub last_read: Option<String>,
    /// Number of notes used in the current context.
    pub used_notes: u32,
}

impl Default for MemoryActivityView {
    fn default() -> Self {
        Self {
            last_write: None,
            last_read: None,
            used_notes: 0,
        }
    }
}

/// Kind of one finalized transcript row. Mirror of `TranscriptKind`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TranscriptKind {
    /// Something the user said/typed.
    You,
    /// Something vox said.
    Vox,
    /// A tool call line.
    Tool,
    /// A tool result line.
    Result,
    /// An error line.
    Error,
    /// A system notice.
    System,
}

/// One immutable row in the scrollable transcript. Mirror of `TranscriptItem`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TranscriptItem {
    /// Stable id so UI lists can key rows.
    pub id: String,
    /// you / vox / tool / result / error / system.
    pub kind: TranscriptKind,
    /// Short label rendered before the text (speaker/tool name).
    pub label: String,
    /// The row's text.
    pub text: String,
}

/// The single source of UI truth, re-published on every change. Mirror of
/// `Snapshot` in `src/protocol/client.ts` (camelCase JSON field names).
/// The host renders it verbatim and keeps no derived state of its own.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    /// Session lifecycle state (drives pill/orb + key handling).
    pub state: VoxState,
    /// Brain name in use (e.g. "claude").
    pub brain: String,
    /// Resolved brain model id.
    pub model: String,
    /// Working directory the session operates in.
    pub cwd: String,
    /// Live STT partial transcript ("" when none).
    pub partial: String,
    /// The in-flight turn, or JSON null between turns.
    /// (`Option` = "may be null" — serde maps JSON null ↔ None.)
    pub current_turn: Option<CurrentTurn>,
    /// Completed turns, oldest first.
    pub history: Vec<HistoryItem>,
    /// Full scrollable conversation: user, vox, tools, errors.
    pub transcript: Vec<TranscriptItem>,
    /// Real-time host routing state for live/background work.
    #[serde(default)]
    pub live_host: LiveHostView,
    /// Background worker tasks tracked independently from voice turns.
    #[serde(default)]
    pub tasks: Vec<TaskView>,
    /// Optional git/session isolation state.
    #[serde(default)]
    pub session_workspace: Option<SessionWorkspaceView>,
    /// Merge/recovery status.
    #[serde(default)]
    pub merge: MergeView,
    /// Memory read/write status.
    #[serde(default)]
    pub memory_activity: MemoryActivityView,
    /// Pending approval, or null when none is open.
    pub permission: Option<PermissionView>,
    /// Last session-level error message, or null.
    pub error: Option<String>,
}

// --- canonical events (mirror of src/core/events.ts) ----------------------------

/// Kind of one kernel event. Mirror of `EventType` (JSON: snake_case).
/// The host must handle at minimum AssistantTextDelta, ToolCall, ToolResult,
/// PermissionRequest, and Error; the rest may be ignored. TurnStart/TurnEnd
/// are advisory, NOT part of the minimum: turn boundaries are fully
/// recoverable from the snapshot flow (`current_turn` appearing/clearing,
/// `history` growing), and this host reads TurnEnd only for its
/// `interrupted` flag (see bridge.rs) and drops TurnStart entirely.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EventType {
    /// Brain reasoning fragment; payload `{text}`.
    Reasoning,
    /// Brain wants to run a tool; payload `{name, args, toolCallId}`.
    ToolCall,
    /// A tool finished; payload `{toolCallId, ok, summary, raw}`.
    ToolResult,
    /// One streamed token of assistant text; payload `{text}`.
    AssistantTextDelta,
    /// Full assistant text after streaming ends; payload `{text}`.
    AssistantTextFinal,
    /// Non-streamed assistant text; payload `{text}`.
    AssistantText,
    /// A turn began; payload `{utterance}`.
    TurnStart,
    /// A turn ended; payload `{interrupted?}`.
    TurnEnd,
    /// A tool needs approval; payload `{toolCallId, action, command, risk}`.
    /// The host surfaces it and answers with [`HostToSidecar::Permission`].
    PermissionRequest,
    /// Something failed; payload `{message, recoverable}`.
    Error,
    /// Memory hub search results (feature spec T14); payload: `{hits: [...]}`.
    MemoryResult,
    /// Full memory node lookup/create/update/pin result; payload `{node}`.
    MemoryItem,
    /// Full memory node list for management views; payload `{nodes, nextCursor?}`.
    MemoryList,
    /// Memory engine stats (feature spec T15 telemetry); payload: `{stats: {...}}`.
    MemoryStats,
    /// Memory store changed (write/forget/import acknowledged); payload: `{nodeCount}`.
    MemoryChanged,
}

/// Whether an event announces intent or a confirmed action. Mirror of `Phase`;
/// narration may only claim something is *done* on `Confirmed`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    /// The brain *wants* to act.
    Intent,
    /// The actuator actually did it.
    Confirmed,
}

/// One canonical kernel event, forwarded verbatim by the sidecar. Mirror of
/// `CanonicalEvent` in `src/core/events.ts` (camelCase JSON field names;
/// `type` is a Rust keyword so the field is renamed explicitly). Payload
/// shapes per event type are documented on [`EventType`] and deliberately
/// kept as free-form JSON here — the envelope is the contract.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CanonicalEvent {
    /// What happened (see [`EventType`] for per-type payload shapes).
    #[serde(rename = "type")]
    pub event_type: EventType,
    /// Event payload; free-form JSON object keyed by `event_type`.
    pub payload: serde_json::Value,
    /// Session this event belongs to; the host filters on it.
    pub session_id: String,
    /// Turn number within the session.
    pub turn_id: u64,
    /// Monotonic event index within the session — ordering guarantee.
    pub seq: u64,
    /// Brain that produced the event.
    pub brain: String,
    /// intent vs confirmed (see [`Phase`]).
    pub phase: Phase,
    /// Unix time in SECONDS with fractional millis (TS `Date.now()/1000`).
    pub ts: f64,
    /// Extension bag; free-form JSON object, usually empty.
    pub meta: serde_json::Value,
}

// --- line codec ------------------------------------------------------------------

/// Encode a host→sidecar message as one NDJSON line (trailing `\n` included),
/// ready to write to the sidecar's stdin.
pub fn encode_host_msg(msg: &HostToSidecar) -> String {
    // serde_json::to_string cannot fail for these types (no maps with
    // non-string keys, no NaN-only floats), so unwrap-with-message is safe
    // and keeps callers free of error plumbing.
    let mut line = serde_json::to_string(msg).expect("HostToSidecar serializes to JSON");
    line.push('\n');
    line
}

/// Decode one line of sidecar stdout into a typed message. Returns `Err` with
/// serde's description when the line is not a known message — the caller
/// should log the line to its own diagnostics and drop it, never crash: one
/// malformed line must not take the host offline.
pub fn decode_sidecar_line(line: &str) -> Result<SidecarToHost, serde_json::Error> {
    serde_json::from_str(line.trim())
}

#[cfg(test)]
mod auth_tests {
    use super::*;
    #[test]
    fn auth_debug_is_redacted_but_wire_roundtrips() {
        let sentinel = "sentinel-secret-token";
        let msg = HostToSidecar::AuthSession {
            access_token: SecretString(sentinel.into()),
            expires_at: 42,
            generation: 7,
        };
        assert!(!format!("{msg:?}").contains(sentinel));
        let wire = encode_host_msg(&msg);
        assert!(wire.contains(sentinel));
        assert_eq!(
            serde_json::from_str::<HostToSidecar>(wire.trim()).unwrap(),
            msg
        );
        assert_eq!(msg.safe_label(), "auth_session");
    }
}
