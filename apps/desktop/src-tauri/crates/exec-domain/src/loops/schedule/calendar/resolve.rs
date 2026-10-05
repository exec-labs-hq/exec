//! Resolving persisted local wall-clock schedules to stable UTC identities.

use chrono::{DateTime, Datelike, Duration, NaiveDate, NaiveTime, TimeZone, Utc};

use super::super::{Schedule, ScheduleError, ALL_WEEKDAYS, MAX_TIMES_PER_DAY};

use super::time::is_zero_padded_time;
use super::types::{DueOccurrence, MissedOccurrence, ResolvedSchedule};

/// Fourteen days covers the widest legal gap (one weekday selected, seven days)
/// plus a full week of headroom for transitions that invalidate a candidate.
const SEARCH_HORIZON_DAYS: i64 = 14;

impl ResolvedSchedule {
    /// Parse and validate a stored schedule.
    ///
    /// `Local` is rejected along with anything else unknown: it means "wherever
    /// this process happens to be", which would give one Loop different meanings
    /// on two machines and no meaning at all in a test.
    pub fn parse(schedule: &Schedule) -> Result<Self, ScheduleError> {
        if schedule.weekdays < 1 || schedule.weekdays > ALL_WEEKDAYS {
            return Err(ScheduleError::Malformed);
        }
        if schedule.times.is_empty() || schedule.times.len() > MAX_TIMES_PER_DAY {
            return Err(ScheduleError::Malformed);
        }
        let mut times = Vec::with_capacity(schedule.times.len());
        for text in &schedule.times {
            if !is_zero_padded_time(text) {
                return Err(ScheduleError::Malformed);
            }
            let time =
                NaiveTime::parse_from_str(text, "%H:%M").map_err(|_| ScheduleError::Malformed)?;
            if times.last().is_some_and(|previous| *previous >= time) {
                return Err(ScheduleError::Malformed);
            }
            times.push(time);
        }
        let zone = schedule
            .timezone
            .parse()
            .map_err(|_| ScheduleError::UnknownTimezone)?;
        Ok(Self {
            times,
            weekdays: schedule.weekdays,
            zone,
        })
    }

    fn selects(&self, date: NaiveDate) -> bool {
        let bit = 1i64 << date.weekday().num_days_from_monday();
        self.weekdays & bit != 0
    }

    /// Resolve one local calendar entry using the earlier instant for fall-back
    /// ambiguity and no instant for spring-forward gaps.
    fn instant_on(&self, date: NaiveDate, time: NaiveTime) -> Option<DateTime<Utc>> {
        match self.zone.from_local_datetime(&date.and_time(time)) {
            chrono::LocalResult::Single(at) => Some(at.with_timezone(&Utc)),
            chrono::LocalResult::Ambiguous(earlier, _) => Some(earlier.with_timezone(&Utc)),
            chrono::LocalResult::None => None,
        }
    }

    /// The first occurrence strictly after `after`.
    pub fn next_after(&self, after: DateTime<Utc>) -> Option<DateTime<Utc>> {
        let start = after.with_timezone(&self.zone).date_naive();
        for offset in 0..=SEARCH_HORIZON_DAYS {
            let date = start.checked_add_signed(Duration::days(offset))?;
            if !self.selects(date) {
                continue;
            }
            for time in &self.times {
                match self.instant_on(date, *time) {
                    Some(at) if at > after => return Some(at),
                    _ => continue,
                }
            }
        }
        None
    }

    /// The latest occurrence at or before `at`, no earlier than `not_before`.
    ///
    /// At most one occurrence becomes due after a long sleep. Older valid
    /// occurrences and nonexistent local times remain an ordered missed record.
    pub fn latest_due(
        &self,
        not_before: Option<DateTime<Utc>>,
        at: DateTime<Utc>,
    ) -> Option<DueOccurrence> {
        let start = at.with_timezone(&self.zone).date_naive();
        let mut latest: Option<DateTime<Utc>> = None;
        let mut missed: Vec<MissedOccurrence> = Vec::new();
        for offset in 0..=SEARCH_HORIZON_DAYS {
            let date = start.checked_sub_signed(Duration::days(offset))?;
            if !self.selects(date) {
                continue;
            }
            for time in self.times.iter().rev() {
                let Some(instant) = self.instant_on(date, *time) else {
                    if latest.is_some() {
                        missed.push(MissedOccurrence {
                            occurrence: None,
                            nonexistent_local_time: true,
                        });
                    }
                    continue;
                };
                if instant > at {
                    continue;
                }
                if not_before.is_some_and(|floor| instant <= floor) {
                    return latest.map(|scheduled_for| DueOccurrence {
                        scheduled_for,
                        missed,
                    });
                }
                match latest {
                    None => latest = Some(instant),
                    Some(_) => missed.push(MissedOccurrence {
                        occurrence: Some(instant),
                        nonexistent_local_time: false,
                    }),
                }
            }
        }
        latest.map(|scheduled_for| DueOccurrence {
            scheduled_for,
            missed,
        })
    }
}
