use super::RunRecord;

/// The durable result of requesting a person-initiated Loop Run.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LoopRunAdmission {
    Admitted(RunRecord),
    Existing(RunRecord),
    Skipped(LoopRunSkipReason),
}

/// A finite reason a person-initiated Loop Run could not be admitted.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LoopRunSkipReason {
    NoActiveRepositoryThread,
    RunStillActive,
    RunAlreadyQueued,
}
