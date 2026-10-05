use super::super::ALL_WEEKDAYS;

/// The smallest gap between two consecutive occurrences of a weekday mask, in
/// seconds. It agrees with `ShortestIntervalSeconds` in the Go service.
pub fn shortest_interval_seconds(weekdays: i64) -> i64 {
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
