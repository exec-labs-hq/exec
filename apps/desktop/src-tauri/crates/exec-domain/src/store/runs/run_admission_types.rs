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
    RunStillActive,
    RunAlreadyQueued,
    /// The person has not chosen which agent runs this Loop.
    AgentNotChosen,
    /// A resume was asked for a pursuit that is not paused, or was resumed already.
    NotPaused,
    /// The paused pursuit's work tree was removed or archived.
    WorkspaceRemoved,
    /// Less than ten minutes remain before the schedule would start again.
    TooCloseToNextTime,
}

impl LoopRunSkipReason {
    /// The finite code the Console shows and tests pin.
    pub fn code(self) -> &'static str {
        match self {
            Self::RunStillActive | Self::RunAlreadyQueued => "already_running",
            Self::AgentNotChosen => "agent_not_chosen",
            Self::NotPaused => "not_paused",
            Self::WorkspaceRemoved => "workspace_removed",
            Self::TooCloseToNextTime => "too_close_to_next_time",
        }
    }
}
