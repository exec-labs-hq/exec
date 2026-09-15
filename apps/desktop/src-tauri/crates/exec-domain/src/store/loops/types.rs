use super::*;

/// What triggers a Loop. `Event` is absent on purpose: there is no event service
/// to trust yet, so it cannot be persisted, only offered as coming soon.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LoopType {
    Goal,
    Scheduled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LoopState {
    Enabled,
    Paused,
}

/// The local Run lifecycle.
///
/// There is no `running`. This release prepares an isolated workspace and stops
/// there, and a status that claimed otherwise would be a lie with a database
/// column behind it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunStatus {
    Queued,
    Preparing,
    Ready,
    Blocked,
    Failed,
    TimeLimitExceeded,
    Stopped,
}

impl RunStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Preparing => "preparing",
            Self::Ready => "ready",
            Self::Blocked => "blocked",
            Self::Failed => "failed",
            Self::TimeLimitExceeded => "time_limit_exceeded",
            Self::Stopped => "stopped",
        }
    }

    pub fn parse(value: &str) -> Result<Self, String> {
        Ok(match value {
            "queued" => Self::Queued,
            "preparing" => Self::Preparing,
            "ready" => Self::Ready,
            "blocked" => Self::Blocked,
            "failed" => Self::Failed,
            "time_limit_exceeded" => Self::TimeLimitExceeded,
            "stopped" => Self::Stopped,
            other => return Err(format!("unknown Run status: {other}")),
        })
    }

    /// A terminal Run can never change again.
    pub fn is_terminal(self) -> bool {
        matches!(self, Self::Failed | Self::TimeLimitExceeded | Self::Stopped)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TriggerKind {
    GoalInitial,
    Schedule,
    RunNow,
}

impl TriggerKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::GoalInitial => "goal_initial",
            Self::Schedule => "schedule",
            Self::RunNow => "run_now",
        }
    }

    pub fn parse(value: &str) -> Result<Self, String> {
        Ok(match value {
            "goal_initial" => Self::GoalInitial,
            "schedule" => Self::Schedule,
            "run_now" => Self::RunNow,
            other => return Err(format!("unknown trigger: {other}")),
        })
    }
}

/// A Loop's recurrence: local wall-clock time, a weekday mask where bit 0 is
/// Monday, and an IANA timezone. Daily is the mask 127.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Schedule {
    pub local_time: String,
    pub weekdays: i64,
    pub timezone: String,
}

/// A Loop as this Mac owns it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoopRecord {
    pub id: String,
    pub organization_id: String,
    pub project_id: String,
    pub name: String,
    pub objective: String,
    #[serde(rename = "type")]
    pub loop_type: LoopType,
    pub state: LoopState,
    pub schedule: Option<Schedule>,
    pub max_run_seconds: i64,
    pub version: i64,
    pub next_due_at_ms: Option<i64>,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

/// Where a page of Run history left off.
#[derive(Debug, Clone)]
pub struct RunCursor {
    pub created_at_ms: i64,
    pub id: String,
}

/// One occurrence of a Loop.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunRecord {
    pub id: String,
    pub loop_id: String,
    pub project_id: String,
    pub trigger_kind: TriggerKind,
    pub status: RunStatus,
    pub scheduled_for_ms: Option<i64>,
    pub version: i64,
    pub definition_version: i64,
    pub name: String,
    pub max_run_seconds: i64,
    pub deadline_at_ms: Option<i64>,
    pub started_at_ms: Option<i64>,
    pub terminal_at_ms: Option<i64>,
    pub reason_code: Option<String>,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

/// Everything a device needs to publish about a Loop, or about a Run.
///
/// The outbox stores complete state rather than a transition, so a lost or
/// superseded message costs nothing to recover from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyncTarget {
    Loop,
    Run,
}

impl SyncTarget {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Loop => "loop",
            Self::Run => "run",
        }
    }
}

/// A claimed unit of setup work.
#[derive(Debug, Clone)]
pub struct ClaimedJob {
    pub run: RunRecord,
    pub objective: String,
    pub report_timestamp_ms: i64,
    pub fence: i64,
    pub attempt: i64,
    pub worker_id: String,
}

/// A claimed outbox row, ready to send.
#[derive(Debug, Clone)]
pub struct ClaimedSync {
    pub target: SyncTarget,
    pub target_id: String,
    pub organization_id: String,
    pub loop_id: String,
    pub payload: String,
    pub payload_version: i64,
}
