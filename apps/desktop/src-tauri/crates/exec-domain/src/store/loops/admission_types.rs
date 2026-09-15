/// Why an occurrence did not become a Run. Finite by construction: these are
/// rendered to a person and recorded in diagnostics, and neither may carry a
/// path, an objective, or anything else the person did not choose to share.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SkipReason {
    LoopPaused,
    ProjectUnavailable,
    RunStillActive,
    RunAlreadyQueued,
    /// The backlog itself is full, which is the only capacity reason that can
    /// refuse a trigger. Earlier builds also refused on execution capacity and
    /// recorded `project_at_capacity` or `host_at_capacity`; those codes still
    /// appear in stored history and the interface still reads them, but
    /// nothing produces them any more - a busy Project makes a Run wait.
    ProjectQueueFull,
    HostQueueFull,
    NonexistentLocalTime,
    ExecUnavailable,
    /// An older occurrence that a newer one replaced during catch-up.
    SupersededByNewerOccurrence,
}

impl SkipReason {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::LoopPaused => "loop_paused",
            Self::ProjectUnavailable => "project_unavailable",
            Self::RunStillActive => "run_still_active",
            Self::RunAlreadyQueued => "run_already_queued",
            Self::ProjectQueueFull => "project_queue_full",
            Self::HostQueueFull => "host_queue_full",
            Self::NonexistentLocalTime => "nonexistent_local_time",
            Self::ExecUnavailable => "exec_unavailable",
            Self::SupersededByNewerOccurrence => "superseded_by_newer_occurrence",
        }
    }
}

/// One occurrence that passed without becoming a Run, as the store records it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MissedOccurrence {
    /// Absent only when the local time did not exist on that date, which is the
    /// one case where there is no instant to name.
    pub occurrence_ms: Option<i64>,
    pub reason: SkipReason,
}

/// The outcome of asking for a Run.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Admission {
    /// A new Run was admitted.
    Admitted(String),
    /// The trigger was already admitted; this is the Run it produced. Returned
    /// for a repeated request id, which is what a retried command looks like.
    Existing(String),
    /// Nothing was admitted, and this is why.
    Skipped(SkipReason),
}
