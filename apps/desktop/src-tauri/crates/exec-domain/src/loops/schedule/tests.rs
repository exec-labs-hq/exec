use super::types::{ScheduleError, ALL_WEEKDAYS};
use super::*;
use crate::store::loops::Schedule;
use chrono::{DateTime, Utc};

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
