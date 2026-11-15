//! One accessibility snapshot has one deadline, shared by every attribute request.
use std::time::{Duration, Instant};
pub(crate) const TOTAL: Duration = Duration::from_secs(2);
const PER_MESSAGE: Duration = Duration::from_millis(600);

pub(super) struct Deadline(Instant);
impl Deadline {
    pub fn new() -> Self {
        Self(Instant::now())
    }
    pub fn timeout(&self) -> Option<f32> {
        remaining(self.0.elapsed())
    }
}
fn remaining(elapsed: Duration) -> Option<f32> {
    let left = TOTAL.checked_sub(elapsed)?;
    (!left.is_zero()).then(|| left.min(PER_MESSAGE).as_secs_f32())
}

/// Unsupported or absent attributes are normal; inability to answer is a failed privacy check.
pub(super) fn absent(status: i32) -> bool {
    matches!(status, -25205 | -25208 | -25212)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn all_attribute_requests_share_one_finite_snapshot_budget() {
        assert_eq!(remaining(Duration::ZERO), Some(0.6));
        assert_eq!(remaining(Duration::from_millis(1800)), Some(0.2));
        assert_eq!(remaining(TOTAL), None);
        assert_eq!(remaining(TOTAL + Duration::from_secs(1)), None);
    }
    #[test]
    fn failed_focused_queries_are_distinct_from_absent_or_unsupported_attributes() {
        for status in [-25205, -25208, -25212] {
            assert!(absent(status));
        }
        for status in [-25204, -25202, -25211, -25200] {
            assert!(!absent(status));
        }
    }
}
