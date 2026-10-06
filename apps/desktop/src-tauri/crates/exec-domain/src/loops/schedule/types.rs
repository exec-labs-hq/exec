use std::fmt;

use serde::{Deserialize, Serialize};

use super::ResolvedSchedule;

/// Every weekday selected, which is what a person means by "daily".
pub const ALL_WEEKDAYS: i64 = 0b111_1111;

/// The most times one day can carry.
pub const MAX_TIMES_PER_DAY: usize = 6;

/// A stable local wall-clock recurrence for a Loop: up to six times on each
/// selected weekday, kept strictly increasing so the list has one spelling.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Schedule {
    pub times: Vec<String>,
    pub weekdays: i64,
    pub timezone: String,
}

impl Schedule {
    /// Decode persisted JSON and reject schedules that cannot be resolved.
    pub fn from_json(value: &str) -> Result<Self, ScheduleError> {
        let schedule = serde_json::from_str::<Self>(value).map_err(|_| ScheduleError::Malformed)?;
        schedule.validate()?;
        Ok(schedule)
    }

    /// Encode the only persisted form after validating it first.
    pub fn to_json(&self) -> Result<String, ScheduleError> {
        self.validate()?;
        serde_json::to_string(self).map_err(|_| ScheduleError::Malformed)
    }

    /// Parse this value into a resolver for Loop-owned storage.
    pub(crate) fn resolve(&self) -> Result<ResolvedSchedule, ScheduleError> {
        ResolvedSchedule::parse(self)
    }

    pub fn validate(&self) -> Result<(), ScheduleError> {
        self.resolve().map(|_| ())
    }
}

/// Whether a persisted Loop schedule should be considered for admission.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ScheduleState {
    Enabled,
    Paused,
}

impl ScheduleState {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Enabled => "enabled",
            Self::Paused => "paused",
        }
    }

    pub(crate) fn parse(value: &str) -> Result<Self, ScheduleError> {
        match value {
            "enabled" => Ok(Self::Enabled),
            "paused" => Ok(Self::Paused),
            _ => Err(ScheduleError::Malformed),
        }
    }
}

/// Why a schedule cannot be stored or resolved.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScheduleError {
    UnknownTimezone,
    Malformed,
}

impl fmt::Display for ScheduleError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnknownTimezone => formatter.write_str("schedule timezone is not recognized"),
            Self::Malformed => formatter.write_str("schedule is not valid"),
        }
    }
}

impl std::error::Error for ScheduleError {}
