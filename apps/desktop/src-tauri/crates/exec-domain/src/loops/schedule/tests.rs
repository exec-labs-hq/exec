use chrono::{TimeZone, Utc};

use super::{Schedule, ScheduleState, ALL_WEEKDAYS};

#[test]
fn persisted_json_requires_a_resolvable_schedule() {
    let schedule = Schedule {
        local_time: "09:30".into(),
        weekdays: ALL_WEEKDAYS,
        timezone: "UTC".into(),
    };

    let encoded = schedule.to_json().unwrap();
    assert_eq!(Schedule::from_json(&encoded).unwrap(), schedule);
    assert!(
        Schedule::from_json(r#"{"localTime":"9:30","weekdays":127,"timezone":"UTC"}"#).is_err()
    );
    assert!(
        Schedule::from_json(r#"{"localTime":"09:30","weekdays":127,"timezone":"Local"}"#).is_err()
    );
}

#[test]
fn enabled_and_paused_states_have_stable_storage_names() {
    let enabled = serde_json::to_string(&ScheduleState::Enabled).unwrap();
    let paused = serde_json::to_string(&ScheduleState::Paused).unwrap();

    assert_eq!(enabled, "\"enabled\"");
    assert_eq!(paused, "\"paused\"");
}

#[test]
fn next_occurrence_is_strictly_after_the_given_instant() {
    let schedule = Schedule {
        local_time: "09:30".into(),
        weekdays: ALL_WEEKDAYS,
        timezone: "UTC".into(),
    };
    let at = Utc.with_ymd_and_hms(2026, 9, 19, 9, 30, 0).unwrap();

    assert_eq!(
        schedule.resolve().unwrap().next_after(at).unwrap(),
        Utc.with_ymd_and_hms(2026, 9, 20, 9, 30, 0).unwrap()
    );
}
