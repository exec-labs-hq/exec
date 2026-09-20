//! Shared runtime state and wire-safe response types.

use super::background_liveness::BackgroundLiveness;
use super::common::*;
use super::{HarnessRequestDiagnostics, HarnessSecrets, WorkerCapabilityRevoker};

// Capability lifetime is bounded to 30s. The token remains single-use, path-scoped, and byte-bound.
// A bounded TTL ensures interrupted or crashed tasks are promptly recovered.
pub const ARTIFACT_GRANT_TTL_SECONDS: i64 = 30;
pub const MAX_ACTIVE_PLAN_SESSIONS: usize = 16;

pub fn plan_tool_policy() -> PlanToolPolicy {
    PlanToolPolicy {
        write_tools: vec![
            "write".into(),
            "edit".into(),
            "delete".into(),
            "move".into(),
            "rename".into(),
            "patch".into(),
            "apply_patch".into(),
            "notebookedit".into(),
        ],
        shell_allowlist: vec![
            "rg".into(),
            "grep".into(),
            "ls".into(),
            "find".into(),
            "cat".into(),
            "head".into(),
            "tail".into(),
            "wc".into(),
            "file".into(),
            "tree".into(),
            "git".into(),
        ],
        git_subcommand_allowlist: vec![
            "log".into(),
            "show".into(),
            "diff".into(),
            "status".into(),
            "ls-files".into(),
            "rev-parse".into(),
            "cat-file".into(),
            "blame".into(),
        ],
    }
}

/// Renderer event carrying a validated, sequence-checked visible harness event.
pub const HARNESS_EVENT: &str = "harness:event";
pub const HARNESS_RESYNCHRONISE: &str = "harness:resynchronise";
/// A sequence gap requires an authoritative snapshot reload for this chat.
/// Safe turn-scoped notice used to preserve visible output and suppress success.
pub const HARNESS_PERSISTENCE_FAILURE: &str = "harness:persistence-failure";
pub const HARNESS_STORAGE_HEALTH: &str = "harness:storage-health";
pub const MAX_PASTED_TEXT_ATTACHMENTS: usize = 10;

/// Renderer-provided clipboard text. Native code turns this into a private
/// conversation artifact before it is visible to the coding harness.
#[derive(Debug, Deserialize)]
pub struct PastedTextAttachmentInput {
    pub text: String,
}

#[derive(Debug, Clone)]
pub struct PastedTextArtifact {
    pub id: String,
    pub link_id: String,
    pub artifact: StoredArtifact,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessPersistenceFailure {
    pub conversation_id: String,
    pub exec_turn_id: Option<String>,
    pub category: &'static str,
    pub scope: &'static str,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessStorageHealth {
    pub state: &'static str,
}

/// The durable projection a thread needs on first paint or after a reconnect.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessConversationSnapshot {
    pub binding: ConversationBinding,
    pub items: Vec<LedgerItem>,
    pub turns: Vec<LedgerTurn>,
    pub tasks: Vec<crate::store::ledger::HarnessSubagentTask>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessArtifactRange {
    pub artifact_id: String,
    pub offset: u64,
    pub byte_count: u64,
    pub total_bytes: u64,
    pub data_base64: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessContentBlockPage {
    pub blocks: Vec<crate::store::ledger::LedgerContentBlock>,
    pub has_more: bool,
}

/// The one persisted conversation a worktree restores on entry.
///
/// The timeline intentionally travels with the binding so the renderer can
/// render durable history before it asks the native harness to reconnect.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessThreadRestore {
    pub conversation: Option<HarnessConversationSnapshot>,
}

pub enum RuntimeState {
    Vacant,
    Starting,
    Running {
        user_id: String,
        bridge: Arc<HarnessHostBridge>,
    },
}

/// A stable, in-process key for work admission. The SQLite thread state is
/// durable admission truth; this gate closes the interval between validating
/// that state and completing a bounded request to the Harness Host.
#[derive(Clone, Eq, Hash, PartialEq)]
pub struct ThreadAdmissionKey {
    pub user_id: String,
    pub thread_id: String,
}

/// A live attachment is per durable conversation, not merely per worktree.
/// This key prevents an explicit resume and message admission from preparing
/// the same agent session at the same time.
#[derive(Clone, Eq, Hash, PartialEq)]
pub struct ConversationAttachmentKey {
    pub user_id: String,
    pub conversation_id: String,
}

/// What a short-lived session is being used for.
///
/// Ownership alone cannot tell these apart, because both carry an opaque owner
/// id, and they have different admission rules: any number of plan and review
/// sessions may run together, while a document turn is deliberately a singleton
/// so that exactly one agent can be writing a person's open document.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScopedSessionKind {
    Plan,
    Document,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlanSessionOwnership {
    pub user_id: String,
    pub plan_id: String,
    pub harness_id: String,
    pub kind: ScopedSessionKind,
    pub repository_audit: Option<RepositoryAudit>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RepositoryAudit {
    pub path: PathBuf,
    pub fingerprint: String,
}

/// One lazily-started host process for this desktop lifetime.
///
/// Starting a host entails a bounded native process handshake, so it happens on
/// a blocking worker rather than Tauri's event loop. The condition variable
/// makes concurrent Settings and composer requests share that one start rather
/// than race to launch two processes.
pub struct HarnessHostRuntime {
    pub state: Mutex<RuntimeState>,
    pub started: Condvar,
    pub store: Arc<Store>,
    pub artifacts: Arc<ArtifactStore>,
    pub artifact_recovery_complete: Arc<Mutex<bool>>,
    pub artifact_recovery_gate: Arc<Mutex<()>>,
    pub commit_health: Arc<CommitHealthMonitor>,
    pub health_supervisor_generation: Arc<AtomicU64>,
    pub diagnostics: Arc<TranscriptDiagnosticCounters>,
    pub events: Arc<dyn EventSink>,
    pub secrets: Arc<dyn HarnessSecrets>,
    pub request_diagnostics: Arc<dyn HarnessRequestDiagnostics>,
    pub worker_capability_revoker: Arc<dyn WorkerCapabilityRevoker>,
    pub diagnostics_directory: Option<PathBuf>,
    pub diagnostic_channel: String,
    pub admission_gates: Mutex<HashMap<ThreadAdmissionKey, Weak<RwLock<()>>>>,
    pub attachment_gates: Mutex<HashMap<ConversationAttachmentKey, Weak<AsyncMutex<()>>>>,
    pub plan_sessions: Arc<Mutex<HashMap<String, PlanSessionOwnership>>>,
    pub review_watchers: Arc<Mutex<HashMap<String, UnboundedSender<ReviewSessionSignal>>>>,
    /// Review sessions that have been closed, newest last.
    ///
    /// A close is not a promise that the adapter has stopped emitting. An event
    /// that arrives after the watcher is gone has no conversation to belong to,
    /// and letting it reach the ledger would quarantine a session that simply
    /// finished and show the person a failure that did not happen. Bounded
    /// because at most three reviewers run at once and this only has to outlive
    /// a close.
    pub retired_review_sessions: Arc<Mutex<VecDeque<String>>>,
    pub(crate) background_liveness: Arc<BackgroundLiveness>,
}

/// How many closed review sessions stay recognizable.
pub const RETIRED_REVIEW_SESSIONS: usize = 64;

/// What a review session's own turn did, reduced to the only three answers a
/// coordinator can act on.
///
/// A review session is not a conversation. Its transcript is never shown, never
/// persisted, and never replayed, so the coordinator needs to know that the
/// turn ended and whether it ended cleanly - nothing else. Reducing the event
/// stream here rather than in the coordinator keeps harness protocol details
/// from leaking into review lifecycle code.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReviewSessionSignal {
    /// The turn finished. Whether it produced valid output is a disk question.
    TurnCompleted,
    /// The turn ended without completing, or the adapter reported an error.
    TurnFailed,
    /// The agent is waiting for a person who will never answer, because a
    /// review session has no surface. Treated as a failure so the run settles
    /// instead of burning its whole ten-minute deadline in silence.
    NeedsAttention,
}
