//! Turning a Loop's schedule into instants.
//!
//! A schedule is a local wall-clock time, a weekday mask where bit 0 is Monday,
//! and an IANA timezone. Everything this module returns is a resolved UTC
//! instant, because that instant is the occurrence's identity: it is what the
//! activation key is built from, and what makes a clock that moves backwards, a
//! reconciliation pass that runs twice, or a timezone database update produce one
//! Run instead of two.
//!
//! Local time is not a continuous line. Twice a year a wall-clock time either
//! does not happen or happens twice, and a scheduler that ignores that either
//! skips a day silently or runs the same occurrence twice with different
//! identities. The rules here are explicit:
//!
//! - A local time that does not exist (spring forward) is **skipped**, and the
//!   caller records why. Inventing an adjacent instant would run a person's Loop
//!   at a time they did not choose.
//! - A local time that happens twice (fall back) uses the **earlier** instant
//!   only. The later one is the same wall-clock time on the same day, and running
//!   twice for one calendar entry is not what "every day at 01:30" means.
//!
//! The calculator takes the current instant as an argument and holds no clock of
//! its own, so every rule above is testable without waiting for October.

use chrono::{DateTime, Datelike, Duration, NaiveDate, NaiveTime, TimeZone, Utc};
use chrono_tz::Tz;

use crate::store::loops::Schedule;

/// Every weekday selected, which is what a person means by "daily".
pub(crate) const ALL_WEEKDAYS: i64 = 0b111_1111;

/// How far ahead the calculator will look for the next valid occurrence.
///
/// Fourteen days covers the widest legal gap (one weekday selected, seven days)
/// plus a full week of headroom for transitions that invalidate a candidate. A
/// bound is required at all events: without one, a schedule whose local time
/// does not exist in some pathological zone becomes an infinite loop inside a
/// background task.
const SEARCH_HORIZON_DAYS: i64 = 14;

/// Why a schedule could not be used.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ScheduleError {
    /// The timezone is not in the IANA database this build carries.
    UnknownTimezone,
    /// The local time is not `HH:MM`, or the weekday mask is empty or too wide.
    Malformed,
}

/// A schedule parsed once, so the calculator is not re-validating strings on
/// every pass over every Loop.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ResolvedSchedule {
    time: NaiveTime,
    weekdays: i64,
    zone: Tz,
}

impl ResolvedSchedule {
    /// Parse and validate a stored schedule.
    ///
    /// `Local` is rejected along with anything else unknown: it means "wherever
    /// this process happens to be", which would give one Loop different meanings
    /// on two machines and no meaning at all in a test.
    pub(crate) fn parse(schedule: &Schedule) -> Result<Self, ScheduleError> {
        if schedule.weekdays < 1 || schedule.weekdays > ALL_WEEKDAYS {
            return Err(ScheduleError::Malformed);
        }
        // The shape is checked before parsing because chrono accepts "9:00" for
        // "%H:%M", while the Go service and the database both require "09:00".
        // One of the three being lenient is how a value round-trips into a form
        // the other two reject.
        if !is_zero_padded_time(&schedule.local_time) {
            return Err(ScheduleError::Malformed);
        }
        let time = NaiveTime::parse_from_str(&schedule.local_time, "%H:%M")
            .map_err(|_| ScheduleError::Malformed)?;
        let zone: Tz = schedule
            .timezone
            .parse()
            .map_err(|_| ScheduleError::UnknownTimezone)?;
        Ok(Self {
            time,
            weekdays: schedule.weekdays,
            zone,
        })
    }

    /// Does this schedule select the given local date?
    fn selects(&self, date: NaiveDate) -> bool {
        // chrono numbers Monday as 0 through `num_days_from_monday`, which is the
        // same origin the mask uses. Keeping both on Monday means the mask a
        // person picked in the UI is the mask stored, sent, and read here.
        let bit = 1i64 << date.weekday().num_days_from_monday();
        self.weekdays & bit != 0
    }

    /// Resolve this schedule's local time on one local date to a UTC instant.
    ///
    /// Returns `None` when that local time does not exist on that date, which is
    /// a real answer rather than an error: the day is skipped and the caller says
    /// so.
    fn instant_on(&self, date: NaiveDate) -> Option<DateTime<Utc>> {
        match self.zone.from_local_datetime(&date.and_time(self.time)) {
            // The ordinary case, and the fall-back case. `earliest` is the rule:
            // one calendar entry is one Run, so the repeated hour uses the first
            // instant and the second is not a separate occurrence.
            chrono::LocalResult::Single(at) => Some(at.with_timezone(&Utc)),
            chrono::LocalResult::Ambiguous(earlier, _) => Some(earlier.with_timezone(&Utc)),
            // Spring forward: this wall-clock time did not happen.
            chrono::LocalResult::None => None,
        }
    }

    /// The first occurrence strictly after `after`.
    ///
    /// Strictly after, so calling this with the occurrence just admitted always
    /// advances. An equal boundary would leave a Loop due forever at the same
    /// instant.
    pub(crate) fn next_after(&self, after: DateTime<Utc>) -> Option<DateTime<Utc>> {
        let start = after.with_timezone(&self.zone).date_naive();
        for offset in 0..=SEARCH_HORIZON_DAYS {
            let date = start.checked_add_signed(Duration::days(offset))?;
            if !self.selects(date) {
                continue;
            }
            match self.instant_on(date) {
                Some(at) if at > after => return Some(at),
                // Either the time does not exist on this date, or it is today and
                // already past. Both mean: keep looking.
                _ => continue,
            }
        }
        None
    }

    /// The latest occurrence at or before `at`, no earlier than `not_before`.
    ///
    /// This is the catch-up rule. A Mac that was asleep for a week owes its owner
    /// one Run, not seven: the person wanted the Loop to have run recently, and
    /// replaying a backlog would flood the queue with work whose moment passed.
    /// The occurrences that were passed over are returned with their own
    /// instants, newest first, so the record says *which* mornings did not run
    /// rather than only how many.
    ///
    /// A date whose local time does not exist is returned too, as a miss with
    /// no instant. That is the honest shape: there was a calendar entry, there
    /// was no moment for it, and "why did this not run on the day the clocks
    /// changed" has an answer instead of a silent gap.
    pub(crate) fn latest_due(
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
            let Some(instant) = self.instant_on(date) else {
                // The clocks moved over this local time. There is no instant to
                // record, and the floor cannot be compared against one, so this
                // is only reported once something newer is actually due.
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
                break;
            }
            match latest {
                None => latest = Some(instant),
                Some(_) => missed.push(MissedOccurrence {
                    occurrence: Some(instant),
                    nonexistent_local_time: false,
                }),
            }
        }
        latest.map(|scheduled_for| DueOccurrence {
            scheduled_for,
            missed,
        })
    }
}

/// Exactly `HH:MM`, zero padded, 24 hour.
fn is_zero_padded_time(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 5
        && bytes[2] == b':'
        && bytes[0].is_ascii_digit()
        && bytes[1].is_ascii_digit()
        && bytes[3].is_ascii_digit()
        && bytes[4].is_ascii_digit()
}

/// One occurrence that is due now, and the older ones it passed over.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct DueOccurrence {
    pub scheduled_for: DateTime<Utc>,
    /// Newest first, bounded by the search horizon.
    pub missed: Vec<MissedOccurrence>,
}

/// One occurrence that did not become a Run, and enough to say why.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct MissedOccurrence {
    /// Absent when the local time did not exist on that date.
    pub occurrence: Option<DateTime<Utc>>,
    pub nonexistent_local_time: bool,
}

/// Milliseconds since the epoch, which is how the store spells an instant.
pub(crate) fn to_ms(at: DateTime<Utc>) -> i64 {
    at.timestamp_millis()
}

/// The inverse, for a value that came out of the store.
pub(crate) fn from_ms(ms: i64) -> Option<DateTime<Utc>> {
    DateTime::from_timestamp_millis(ms)
}

/// The smallest gap between two consecutive occurrences of a weekday mask, in
/// seconds.
///
/// Mirrors `ShortestIntervalSeconds` in the Go service, which refuses a Loop
/// whose time limit is at least this long: such a Loop can never produce a second
/// Run, because the first still holds its only active place when the next
/// occurrence is due.
pub(crate) fn shortest_interval_seconds(weekdays: i64) -> i64 {
    const DAY: i64 = 24 * 60 * 60;
    if !(1..=ALL_WEEKDAYS).contains(&weekdays) {
        return 0;
    }
    let mut shortest = 7;
    for from in 0..7 {
        if weekdays & (1 << from) == 0 {
            continue;
        }
        for gap in 1..=7 {
            if weekdays & (1 << ((from + gap) % 7)) != 0 {
                shortest = shortest.min(gap);
                break;
            }
        }
    }
    shortest * DAY
}

#[cfg(test)]
mod tests {
    use super::*;

    fn schedule(local_time: &str, weekdays: i64, timezone: &str) -> Schedule {
        Schedule {
            local_time: local_time.to_string(),
            weekdays,
            timezone: timezone.to_string(),
        }
    }

    fn at(text: &str) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339(text)
            .unwrap()
            .with_timezone(&Utc)
    }

    #[test]
    fn a_daily_schedule_advances_one_day_at_a_time() {
        let resolved = ResolvedSchedule::parse(&schedule("09:30", ALL_WEEKDAYS, "UTC")).unwrap();
        assert_eq!(
            resolved.next_after(at("2026-03-01T09:29:59Z")),
            Some(at("2026-03-01T09:30:00Z")),
        );
        // Strictly after: asking again from the occurrence itself must advance,
        // or a Loop stays due at the same instant forever.
        assert_eq!(
            resolved.next_after(at("2026-03-01T09:30:00Z")),
            Some(at("2026-03-02T09:30:00Z")),
        );
    }

    #[test]
    fn a_weekly_schedule_only_selects_its_own_days() {
        // Monday and Thursday.
        let resolved = ResolvedSchedule::parse(&schedule("07:00", 0b000_1001, "UTC")).unwrap();
        // 2026-03-02 is a Monday.
        assert_eq!(
            resolved.next_after(at("2026-03-02T07:00:00Z")),
            Some(at("2026-03-05T07:00:00Z")),
        );
        assert_eq!(
            resolved.next_after(at("2026-03-05T07:00:00Z")),
            Some(at("2026-03-09T07:00:00Z")),
        );
    }

    /// New York moves 02:00 to 03:00 on 2026-03-08, so 02:30 does not happen. A
    /// scheduler that invented 03:30 would run somebody's Loop at a time they did
    /// not choose; one that looped looking for 02:30 would hang.
    #[test]
    fn a_local_time_that_does_not_exist_is_skipped_not_invented() {
        let resolved =
            ResolvedSchedule::parse(&schedule("02:30", ALL_WEEKDAYS, "America/New_York")).unwrap();
        let next = resolved.next_after(at("2026-03-07T12:00:00Z")).unwrap();
        // 2026-03-07 02:30 EST already passed, 03-08 02:30 does not exist, so the
        // next occurrence is 03-09.
        assert_eq!(next, at("2026-03-09T06:30:00Z"));
    }

    /// New York repeats 01:00 to 02:00 on 2026-11-01. One calendar entry is one
    /// Run, so the earlier instant wins and the repeated hour is not a second
    /// occurrence.
    #[test]
    fn a_repeated_local_time_uses_the_earlier_instant_only() {
        let resolved =
            ResolvedSchedule::parse(&schedule("01:30", ALL_WEEKDAYS, "America/New_York")).unwrap();
        let next = resolved.next_after(at("2026-10-31T12:00:00Z")).unwrap();
        // 05:30Z is 01:30 EDT, the first of the two. 06:30Z would be the repeat.
        assert_eq!(next, at("2026-11-01T05:30:00Z"));
        assert_eq!(
            resolved.next_after(next),
            Some(at("2026-11-02T06:30:00Z")),
            "the following day is on standard time",
        );
    }

    /// A Mac asleep for a week owes its owner one Run, not seven.
    #[test]
    fn catch_up_admits_the_latest_occurrence_and_counts_the_rest() {
        let resolved = ResolvedSchedule::parse(&schedule("01:00", ALL_WEEKDAYS, "UTC")).unwrap();
        let due = resolved
            .latest_due(Some(at("2026-03-01T01:00:00Z")), at("2026-03-05T12:00:00Z"))
            .unwrap();
        assert_eq!(due.scheduled_for, at("2026-03-05T01:00:00Z"));
        assert_eq!(
            due.missed
                .iter()
                .filter_map(|missed| missed.occurrence)
                .collect::<Vec<_>>(),
            vec![
                at("2026-03-04T01:00:00Z"),
                at("2026-03-03T01:00:00Z"),
                at("2026-03-02T01:00:00Z"),
            ],
            "a person asking which mornings did not run gets the mornings, not a count",
        );
    }

    /// The day the clocks skip over a Loop's local time is a day it did not
    /// run, and a person deserves to be told which day rather than left with a
    /// silent gap in the history.
    #[test]
    fn a_day_whose_local_time_does_not_exist_is_recorded_as_a_miss() {
        let resolved =
            ResolvedSchedule::parse(&schedule("02:30", ALL_WEEKDAYS, "America/New_York")).unwrap();
        // 2026-03-08 02:30 does not exist in New York.
        let due = resolved
            .latest_due(Some(at("2026-03-07T07:30:00Z")), at("2026-03-09T12:00:00Z"))
            .unwrap();
        assert_eq!(due.scheduled_for, at("2026-03-09T06:30:00Z"));
        assert_eq!(
            due.missed,
            vec![MissedOccurrence {
                occurrence: None,
                nonexistent_local_time: true,
            }],
        );
    }

    #[test]
    fn nothing_is_due_when_the_cursor_is_already_current() {
        let resolved = ResolvedSchedule::parse(&schedule("01:00", ALL_WEEKDAYS, "UTC")).unwrap();
        assert_eq!(
            resolved.latest_due(Some(at("2026-03-05T01:00:00Z")), at("2026-03-05T12:00:00Z")),
            None,
        );
    }

    /// The identity of an occurrence is a UTC instant, so a clock that jumps
    /// backwards recomputes the same value and the store's uniqueness does the
    /// rest.
    #[test]
    fn an_occurrence_resolves_to_the_same_instant_however_often_it_is_computed() {
        let resolved =
            ResolvedSchedule::parse(&schedule("01:00", ALL_WEEKDAYS, "Europe/Berlin")).unwrap();
        let first = resolved
            .latest_due(None, at("2026-06-10T09:00:00Z"))
            .unwrap();
        let again = resolved
            .latest_due(None, at("2026-06-10T09:00:00Z"))
            .unwrap();
        assert_eq!(first.scheduled_for, again.scheduled_for);
        assert_eq!(first.scheduled_for, at("2026-06-09T23:00:00Z"));
    }

    #[test]
    fn a_machine_relative_or_unknown_zone_is_refused() {
        for zone in ["Local", "Mars/Olympus", ""] {
            assert_eq!(
                ResolvedSchedule::parse(&schedule("09:00", ALL_WEEKDAYS, zone)),
                Err(ScheduleError::UnknownTimezone),
                "zone {zone} must not resolve",
            );
        }
    }

    #[test]
    fn a_malformed_time_or_mask_is_refused() {
        assert_eq!(
            ResolvedSchedule::parse(&schedule("9:00", ALL_WEEKDAYS, "UTC")),
            Err(ScheduleError::Malformed),
        );
        assert_eq!(
            ResolvedSchedule::parse(&schedule("24:00", ALL_WEEKDAYS, "UTC")),
            Err(ScheduleError::Malformed),
        );
        assert_eq!(
            ResolvedSchedule::parse(&schedule("09:00", 0, "UTC")),
            Err(ScheduleError::Malformed),
        );
        assert_eq!(
            ResolvedSchedule::parse(&schedule("09:00", ALL_WEEKDAYS + 1, "UTC")),
            Err(ScheduleError::Malformed),
        );
    }

    /// Must agree with `ShortestIntervalSeconds` in the Go service, which refuses
    /// a time limit at least this long.
    #[test]
    fn the_shortest_interval_matches_the_service() {
        const DAY: i64 = 24 * 60 * 60;
        assert_eq!(shortest_interval_seconds(ALL_WEEKDAYS), DAY);
        assert_eq!(shortest_interval_seconds(0b000_0001), 7 * DAY);
        assert_eq!(shortest_interval_seconds(0b001_1111), DAY);
        assert_eq!(shortest_interval_seconds(0b000_1001), 3 * DAY);
        // Monday and Sunday are adjacent across the week boundary.
        assert_eq!(shortest_interval_seconds(0b100_0001), DAY);
        assert_eq!(shortest_interval_seconds(0), 0);
    }
}
