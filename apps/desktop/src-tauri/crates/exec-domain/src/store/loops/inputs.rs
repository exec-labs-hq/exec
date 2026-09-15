use super::*;

pub struct NewLoop {
    pub id: String,
    pub organization_id: String,
    pub project_id: String,
    pub name: String,
    pub objective: String,
    pub loop_type: LoopType,
    pub schedule: Option<Schedule>,
    pub max_run_seconds: i64,
    /// The first occurrence, already resolved to UTC by the scheduler. Absent for
    /// a Goal Loop, which runs once immediately.
    pub next_due_at_ms: Option<i64>,
}

/// A validated edit. Absent fields are unchanged.
#[derive(Debug, Clone, Default)]
pub struct LoopPatch {
    /// What the caller believes this Loop's trigger is.
    ///
    /// An edit may not change it. A Goal Loop and a scheduled Loop differ in
    /// when a Run is admitted and in what their existing Runs meant, and
    /// quietly ignoring a changed trigger - which is what happened before -
    /// showed a person a saved form that had discarded half of what they
    /// chose. Refusing says so.
    pub loop_type: Option<LoopType>,
    pub name: Option<String>,
    pub objective: Option<String>,
    pub state: Option<LoopState>,
    pub schedule: Option<Schedule>,
    pub max_run_seconds: Option<i64>,
    /// Recomputed by the caller whenever the schedule or state changes, because
    /// the occurrence calculator lives with the scheduler, not with storage.
    pub next_due_at_ms: Option<Option<i64>>,
}
