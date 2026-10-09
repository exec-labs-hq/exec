//! How hard-won a lesson was, read from the roles tagged on its session.
//!
//! A lesson that cost the person a correction, or the agent a wall, is one a
//! future agent most needs. A smooth error-then-fix is still worth keeping, so a
//! low score is shown to the reviewer and never a reason to drop the lesson.

use exec_memory_protocol::errors::MemoryProtocolError;
use rusqlite::Connection;

use crate::judge::thresholds::{
    CONFIDENCE_CORRECTION_POINTS, CONFIDENCE_FULL_POINTS, CONFIDENCE_STRUGGLE_POINTS,
};

/// Confidence in `0.0..=1.0` from the session's tagged events.
pub(super) fn score(conn: &Connection, trajectory_id: &str) -> Result<f64, MemoryProtocolError> {
    let (corrections, struggles): (u32, u32) = conn
        .query_row(
            "SELECT COALESCE(SUM(story_role = 'user_correction'), 0),
                    COALESCE(SUM(story_role IN ('retry', 'dead_end')), 0)
             FROM trajectory_events WHERE trajectory_id = ?1 AND is_active = 1",
            [trajectory_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|error| MemoryProtocolError::Internal(error.to_string()))?;
    Ok(from_counts(corrections, struggles))
}

fn from_counts(corrections: u32, struggles: u32) -> f64 {
    let points = corrections
        .saturating_mul(CONFIDENCE_CORRECTION_POINTS)
        .saturating_add(struggles.saturating_mul(CONFIDENCE_STRUGGLE_POINTS));
    (f64::from(points) / f64::from(CONFIDENCE_FULL_POINTS)).min(1.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_signal_is_zero_and_one_correction_is_full() {
        assert_eq!(from_counts(0, 0), 0.0);
        assert_eq!(from_counts(1, 0), 1.0);
    }

    #[test]
    fn struggles_add_up_and_the_score_never_exceeds_one() {
        assert_eq!(from_counts(0, 1), 0.5);
        assert_eq!(from_counts(0, 2), 1.0);
        assert_eq!(from_counts(40, 40), 1.0);
        assert_eq!(from_counts(u32::MAX, u32::MAX), 1.0);
    }
}
