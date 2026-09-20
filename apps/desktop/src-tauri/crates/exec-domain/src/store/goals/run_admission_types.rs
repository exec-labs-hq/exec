use super::RunRecord;

/// The durable result of requesting a person-initiated Goal Run.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GoalRunAdmission {
    Admitted(RunRecord),
    Existing(RunRecord),
    Skipped(GoalRunSkipReason),
}

/// A finite reason a person-initiated Goal Run could not be admitted.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GoalRunSkipReason {
    NoActiveRepositoryThread,
    RunStillActive,
    RunAlreadyQueued,
}
