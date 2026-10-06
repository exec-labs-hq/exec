use chrono::{NaiveTime, Timelike};

use super::super::ALL_WEEKDAYS;

const MINUTES_PER_DAY: i64 = 24 * 60;
const MINUTES_PER_WEEK: i64 = 7 * MINUTES_PER_DAY;

/// The smallest gap between two consecutive occurrences across a whole week,
/// in seconds, counting the wrap from the last occurrence back to the first.
///
/// Gaps are nominal wall-clock gaps: a daylight saving shift moves one real
/// gap by an hour, which the ten minute margin on a time limit does not cover,
/// so a limit is also kept clear of the day length by the caller.
pub fn shortest_interval_seconds(weekdays: i64, times: &[NaiveTime]) -> i64 {
    if !(1..=ALL_WEEKDAYS).contains(&weekdays) || times.is_empty() {
        return 0;
    }
    let mut occurrences: Vec<i64> = (0..7)
        .filter(|day| weekdays & (1 << day) != 0)
        .flat_map(|day| {
            times.iter().map(move |time| {
                day * MINUTES_PER_DAY + i64::from(time.hour()) * 60 + i64::from(time.minute())
            })
        })
        .collect();
    occurrences.sort_unstable();
    occurrences.dedup();
    let wrap = occurrences[0] + MINUTES_PER_WEEK - occurrences[occurrences.len() - 1];
    let shortest = occurrences
        .windows(2)
        .map(|pair| pair[1] - pair[0])
        .chain(std::iter::once(wrap))
        .min()
        .unwrap_or(MINUTES_PER_WEEK);
    shortest * 60
}
