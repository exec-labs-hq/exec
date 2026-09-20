use chrono::{DateTime, Utc};

use super::scheduler::classify_misses;
use crate::goal::schedule::MissedOccurrence;
use crate::store::goals::{GoalScheduleSkipReason, MissedGoalOccurrence};

fn at(text: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(text)
        .expect("test timestamp is valid")
        .with_timezone(&Utc)
}

#[test]
fn scheduler_classifies_calendar_downtime_and_superseded_misses_distinctly() {
    let unavailable_until = at("2026-09-19T09:00:00Z");
    let missed = classify_misses(
        &[
            MissedOccurrence {
                occurrence: None,
                nonexistent_local_time: true,
            },
            MissedOccurrence {
                occurrence: Some(at("2026-09-19T08:00:00Z")),
                nonexistent_local_time: false,
            },
            MissedOccurrence {
                occurrence: Some(at("2026-09-19T10:00:00Z")),
                nonexistent_local_time: false,
            },
        ],
        unavailable_until.timestamp_millis(),
    );

    assert_eq!(
        missed,
        vec![
            MissedGoalOccurrence {
                occurrence_ms: None,
                reason: GoalScheduleSkipReason::NonexistentLocalTime,
            },
            MissedGoalOccurrence {
                occurrence_ms: Some(at("2026-09-19T08:00:00Z").timestamp_millis()),
                reason: GoalScheduleSkipReason::ExecUnavailable,
            },
            MissedGoalOccurrence {
                occurrence_ms: Some(at("2026-09-19T10:00:00Z").timestamp_millis()),
                reason: GoalScheduleSkipReason::SupersededByNewerOccurrence,
            },
        ],
    );
}
