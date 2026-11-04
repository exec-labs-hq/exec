use serde::{Deserialize, Serialize};

use crate::orchestration::types::WorkerRole;

/// Upper bound on the per-run worker setting.
///
/// This is a defensive clamp against a corrupt or hostile configuration
/// value, not a product limit. How many workers a piece of work needs is a
/// property of that work, so the product limit is the user's setting and this
/// only stops a nonsense number from reaching the scheduler.
pub const MAX_ACTIVE_WORKERS_CEILING: i64 = 64;

/// Upper bound on concurrent file-changing workers in one run.
///
/// Stays small on purpose. Workers in a run share one worktree, so this is a
/// correctness bound rather than a capacity one: the orchestrator is expected
/// to sequence writes, and the write lease enforces it if the orchestrator
/// errs.
pub const MAX_ACTIVE_MUTATION_WORKERS_CEILING: i64 = 2;

/// Lower and upper guard rails for the machine ceiling.
///
/// The floor keeps even a tiny host able to run a useful delegation tree. The
/// cap stops a very large host from fanning out to a worker count that would
/// exhaust memory or bury the user, no matter how many cores it reports.
const MACHINE_ACTIVE_WORKERS_FLOOR: i64 = 8;
const MACHINE_ACTIVE_WORKERS_CAP: i64 = 48;

/// Hard ceiling on concurrently active workers for one person, across every
/// run on the machine.
///
/// Per-run limits answer "how much parallelism does this work want". This
/// answers "how much can this computer actually survive", and no per-run
/// setting may exceed it. Without it, N concurrent runs each honouring their
/// own limit could still spawn an unbounded number of agent processes.
///
/// This also caps the whole delegation tree: a control root, its
/// sub-orchestrators, and every leaf are all workers of one person, so a tree
/// with more than this many *concurrently active* nodes cannot fully expand at
/// once. That is intended - deeper or wider work proceeds as earlier workers
/// settle and free capacity - and it is a queuing bound, never a hang.
///
/// The value is derived from the host rather than fixed: each active worker is
/// a full agent process that bursts CPU and holds real memory, so the safe
/// number scales with the machine. Agents are I/O-bound (mostly waiting on the
/// model), so `cores * 4` is the usual heuristic, clamped to the guard rails
/// above so it is never uselessly small nor dangerously large.
pub fn machine_active_workers_ceiling() -> i64 {
    let cores = std::thread::available_parallelism()
        .map(|count| count.get() as i64)
        .unwrap_or(2);
    (cores * 4).clamp(MACHINE_ACTIVE_WORKERS_FLOOR, MACHINE_ACTIVE_WORKERS_CAP)
}

/// How long a worker may be silent before Exec says it is checking on it.
///
/// This is deliberately not a failure threshold. It changes the words on screen
/// from "working" to "no recent update", and nothing else: a quiet agent is an
/// observation, and calling it dead without a terminal event is the lie this
/// bound exists to prevent.
pub const QUIET_AFTER_MS: i64 = 120_000;

pub const MAX_TASK_BYTES: usize = 16 * 1024;
pub const MAX_TITLE_BYTES: usize = 120;

// ---------------------------------------------------------------------------
// Public shapes
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MutationCapability {
    ReadOnly,
    Mutating,
}

impl MutationCapability {
    pub fn is_mutating(self) -> bool {
        self == Self::Mutating
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::ReadOnly => "read_only",
            Self::Mutating => "mutating",
        }
    }

    pub fn parse(value: &str) -> Self {
        match value {
            "mutating" => Self::Mutating,
            _ => Self::ReadOnly,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InterfaceMode {
    Managed,
    Terminal,
    /// A connected external coordinator; never an execution candidate.
    External,
}

impl InterfaceMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Managed => "managed",
            Self::Terminal => "terminal",
            Self::External => "external",
        }
    }

    pub fn parse(value: &str) -> Self {
        match value {
            "terminal" => Self::Terminal,
            "external" => Self::External,
            _ => Self::Managed,
        }
    }
}

/// The policy values admission needs, resolved from the organization's cloud
/// configuration by the caller and passed in. The store clamps them defensively
/// so a bad value can never widen a limit past what this build can run.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AdmissionLimits {
    pub max_active_workers: i64,
    pub max_active_mutation_workers: i64,
    pub delegation_enabled: bool,
}

impl AdmissionLimits {
    pub fn clamped(self) -> Self {
        Self {
            max_active_workers: self.max_active_workers.clamp(1, MAX_ACTIVE_WORKERS_CEILING),
            max_active_mutation_workers: self
                .max_active_mutation_workers
                .clamp(1, MAX_ACTIVE_MUTATION_WORKERS_CEILING),
            delegation_enabled: self.delegation_enabled,
        }
    }
}

/// How a worker is doing, derived rather than mirrored.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkerLiveness {
    Starting,
    Queued,
    Working,
    /// The coordinator has no active turn while direct child work remains.
    WaitingForChildren,
    NeedsParent,
    Quiet,
    Ready,
    /// Durable cancellation intent exists for this still-live attempt.
    Stopping,
    Stopped,
    Failed,
}

impl WorkerLiveness {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Starting => "starting",
            Self::Queued => "queued",
            Self::Working => "working",
            Self::WaitingForChildren => "waiting_for_children",
            Self::NeedsParent => "needs_parent",
            Self::Quiet => "quiet",
            Self::Ready => "ready",
            Self::Stopping => "stopping",
            Self::Stopped => "stopped",
            Self::Failed => "failed",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "starting" => Some(Self::Starting),
            "queued" => Some(Self::Queued),
            "working" => Some(Self::Working),
            "waiting_for_children" => Some(Self::WaitingForChildren),
            "needs_parent" => Some(Self::NeedsParent),
            "quiet" => Some(Self::Quiet),
            "ready" => Some(Self::Ready),
            "stopping" => Some(Self::Stopping),
            "stopped" => Some(Self::Stopped),
            "failed" => Some(Self::Failed),
            _ => None,
        }
    }
}

/// The parent-facing outcome of one delegation request.
///
/// This exists before a worker does. A refused request therefore remains
/// visible without inventing a worker, terminal, or worktree mutation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DelegationReceiptState {
    Pending,
    Queued,
    Started,
    Refused,
    Settled,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DelegationReceiptView {
    pub id: String,
    pub role_id: String,
    pub state: DelegationReceiptState,
    pub worker_id: Option<String>,
    pub queue_id: Option<String>,
    pub failure_code: Option<String>,
    pub failure_message: Option<String>,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

/// Inputs required to create one parent-owned delegation receipt.
pub struct DelegationReceiptRequest<'a> {
    pub user_id: &'a str,
    pub thread_id: &'a str,
    pub parent_conversation_id: &'a str,
    pub role_id: &'a str,
    /// The parent agent's stated objective. It becomes the Loop identity on
    /// the first delegation, never a worker display label.
    pub task: &'a str,
    pub idempotency_key: Option<&'a str>,
    pub now_ms: i64,
}

/// Creation returns an existing receipt when an idempotency key was replayed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DelegationReceiptCreate {
    pub receipt: DelegationReceiptView,
    pub created: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerView {
    pub id: String,
    /// Direct durable parent.  The tree is never inferred from titles or
    /// process ancestry, so the Console can render it after a daemon restart.
    pub parent_worker_id: Option<String>,
    /// The authority class granted at admission time.
    pub role: WorkerRole,
    pub role_id: String,
    pub role_name: String,
    pub planner: bool,
    pub title: String,
    pub mutation_capability: MutationCapability,
    pub liveness: WorkerLiveness,
    pub generation: i64,
    pub interface_mode: InterfaceMode,
    pub harness_id: Option<String>,
    pub model_id: Option<String>,
    pub model_effort: Option<String>,
    pub conversation_id: Option<String>,
    pub terminal_slot_id: Option<String>,
    pub last_activity: Option<String>,
    /// Bounded worker-authored report retained after a terminal PTY exits.
    pub latest_report: Option<String>,
    /// Whether the retained report came from the worker or was captured from
    /// its final managed-chat message.
    pub latest_report_source: Option<String>,
    /// Monotonic report revision for a parent that polls the full run view.
    pub latest_report_revision: Option<i64>,
    /// Personal-only result proof. Paths and worker text never enter this receipt.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub personal_receipt: Option<super::personal_receipts::PersonalWorkerReceipt>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub waiting_on: Option<super::personal_waits::PersonalWaitingOn>,
    /// Fresh daemon-authored status mirrored from the worker folder.
    pub status_state: Option<WorkerLiveness>,
    /// Bounded companion to [`Self::status_state`].
    pub headline: Option<String>,
    /// Assigned task prompt or instruction for this worker.
    pub task: Option<String>,
    pub last_event_at_ms: i64,
    pub started_at_ms: Option<i64>,
    pub ended_at_ms: Option<i64>,
    pub may_have_mutated: bool,
    pub failure_code: Option<String>,
    pub holds_write_lease: bool,
    /// Where the agent sits in the tree, and what the Console addresses it by.
    #[serde(default)]
    pub path: Option<String>,
    /// `shared` with its parent's worktree, or `worktree` for its own temporary one.
    #[serde(default = "shared_isolation")]
    pub isolation: String,
    #[serde(default)]
    pub worktree_id: Option<String>,
    /// `builtin`, `settings`, or `adhoc` for a role made on the fly.
    #[serde(default = "builtin_role_source")]
    pub role_source: String,
    #[serde(default)]
    pub saved_role_id: Option<String>,
    /// Questions this agent asked that still wait for an answer.
    #[serde(default)]
    pub open_questions: i64,
    /// True when this isolated worker's changes were promoted to the parent worktree.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub promoted: bool,
}

fn shared_isolation() -> String {
    "shared".to_string()
}

fn builtin_role_source() -> String {
    "builtin".to_string()
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunView {
    pub run_id: String,
    pub thread_id: String,
    pub parent_conversation_id: Option<String>,
    pub parent_title: String,
    pub created_at_ms: i64,
    pub workers: Vec<WorkerView>,
    pub receipts: Vec<DelegationReceiptView>,
    /// Task-level Artifact and Canvas manifests discovered natively in the Task folder. The
    /// worker association is unproven, so no worker owns an entry here.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub personal_resources: Vec<super::personal_receipts::PersonalResource>,
    /// Set when autonomous progress has stopped and is waiting for a person
    /// to approve continuing. `None` while the run is progressing normally.
    pub wakes_paused_at_ms: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub external_session_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub external_client_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub external_connection_state: Option<String>,
}

/// Everything the caller must supply to admit one worker. The role facts are a
/// snapshot resolved from the organization's cloud configuration; nothing here
/// is read back out of a local roles table because there is none.
#[derive(Debug, Clone)]
pub struct AdmitWorker<'a> {
    pub user_id: &'a str,
    pub thread_id: &'a str,
    pub parent_conversation_id: &'a str,
    pub role_id: &'a str,
    pub role_name: &'a str,
    pub mutation_capability: MutationCapability,
    pub planner_capability: bool,
    pub candidate_position: i64,
    pub interface_mode: InterfaceMode,
    pub harness_id: &'a str,
    pub model_id: Option<&'a str>,
    pub model_effort: Option<&'a str>,
    pub title: &'a str,
    pub task: &'a str,
    /// A parent receipt already recorded by the unified delegated-start path.
    pub delegation_receipt_id: Option<&'a str>,
    pub limits: AdmissionLimits,
    pub now_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Admission {
    pub run_id: String,
    pub worker_id: String,
    pub generation: i64,
    pub lease_fence: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AdmissionRefusal {
    RunRequiresRepository,
    DelegationDisabled,
    WorkerLimit,
    MutationLimit,
    WriteLeaseHeld,
    /// The Loop Run these children belong to has finished.
    ParentClosed,
}

impl AdmissionRefusal {
    pub fn code(self) -> &'static str {
        match self {
            Self::RunRequiresRepository => "run_requires_repository",
            Self::DelegationDisabled => "delegation_disabled",
            Self::WorkerLimit => "worker_limit_reached",
            Self::MutationLimit => "mutation_worker_limit_reached",
            Self::WriteLeaseHeld => "write_lease_held",
            Self::ParentClosed => "parent_closed",
        }
    }
}

pub enum AdmissionOutcome {
    Admitted(Admission),
    Refused(AdmissionRefusal),
}

/// Where one skill file was published on this computer and what Exec found.
/// Machine-local: the files are on this disk, and switching account or workspace
/// does not move them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillInstallation {
    pub destination: String,
    pub skill_name: String,
    pub state: String,
    pub conflict_detail: Option<String>,
    pub observed_at_ms: i64,
}
/// Where a worker lives. Used by guards, never sent to the renderer as-is.
#[derive(Debug, Clone)]
pub struct WorkerScope {
    pub run_id: String,
    pub thread_id: String,
    pub parent_conversation_id: String,
    pub role_id: String,
    pub parent_worker_id: Option<String>,
    pub role: WorkerRole,
    pub generation: i64,
    pub task: String,
    pub conversation_id: Option<String>,
    /// How the current attempt runs. A terminal worker is stopped by killing its
    /// PTY, a managed worker by closing its conversation, so the caller needs to
    /// know which it is holding.
    pub interface_mode: String,
    /// The PTY that hosts a terminal worker's current attempt, if any. This is
    /// what a stop must terminate so a killed worker does not leave a live agent
    /// holding the shared worktree.
    pub terminal_slot_id: Option<String>,
    /// The authoritative attempt state. Capability validation consults this on
    /// every request, so a settled worker cannot retain command access.
    pub attempt_state: String,
    /// The model reasoning effort configured for this attempt, if any.
    pub model_effort: Option<String>,
}
