use chrono::{DateTime, NaiveTime, Utc};
use chrono_tz::Tz;

/// A schedule parsed once, so the calculator is not re-validating strings on
/// every pass over every Loop.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedSchedule {
    /// Strictly increasing local times of day.
    pub times: Vec<NaiveTime>,
    pub weekdays: i64,
    pub zone: Tz,
}

/// One occurrence that is due now, and the older ones it passed over.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DueOccurrence {
    pub scheduled_for: DateTime<Utc>,
    /// Newest first, bounded by the search horizon.
    pub missed: Vec<MissedOccurrence>,
}

/// One occurrence that did not become a Run, and enough to say why.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MissedOccurrence {
    /// Absent when the local time did not exist on that date.
    pub occurrence: Option<DateTime<Utc>>,
    pub nonexistent_local_time: bool,
}
