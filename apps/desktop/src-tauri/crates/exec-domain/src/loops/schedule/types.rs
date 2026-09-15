use chrono::{DateTime, NaiveTime, Utc};
use chrono_tz::Tz;

/// Every weekday selected, which is what a person means by "daily".
pub const ALL_WEEKDAYS: i64 = 0b111_1111;

/// Why a schedule could not be used.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScheduleError {
    /// The timezone is not in the IANA database this build carries.
    UnknownTimezone,
    /// The local time is not `HH:MM`, or the weekday mask is empty or too wide.
    Malformed,
}

/// A schedule parsed once, so the calculator is not re-validating strings on
/// every pass over every Loop.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedSchedule {
    pub time: NaiveTime,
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
