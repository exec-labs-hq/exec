//! Reads a stored confidence score as a High, Medium or Low band.
//!
//! The score is data and the bands are policy. Only the score is stored, so moving
//! a band edge in `thresholds` re-classifies every existing suggestion at once.

use exec_memory_protocol::types::ConfidenceLevel;

use super::thresholds::{HIGH_CONFIDENCE_MIN, MEDIUM_CONFIDENCE_MIN};

/// The band for a stored score. Every suggestion is scored when it is written.
pub fn level(score: f64) -> ConfidenceLevel {
    // Each band includes its lower edge. A score that is not a number is Low, the
    // conservative reading, because both comparisons fail.
    if score >= HIGH_CONFIDENCE_MIN {
        ConfidenceLevel::High
    } else if score >= MEDIUM_CONFIDENCE_MIN {
        ConfidenceLevel::Medium
    } else {
        ConfidenceLevel::Low
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_scores_the_scorer_can_produce_map_to_one_band_each() {
        assert_eq!(level(0.0), ConfidenceLevel::Low);
        assert_eq!(level(0.5), ConfidenceLevel::Medium);
        assert_eq!(level(1.0), ConfidenceLevel::High);
    }

    #[test]
    fn each_band_includes_its_lower_edge() {
        assert_eq!(level(0.8), ConfidenceLevel::High);
        assert_eq!(level(0.7999), ConfidenceLevel::Medium);
        assert_eq!(level(0.5), ConfidenceLevel::Medium);
        assert_eq!(level(0.4999), ConfidenceLevel::Low);
    }

    #[test]
    fn a_score_that_is_not_a_number_reads_as_low() {
        assert_eq!(level(f64::NAN), ConfidenceLevel::Low);
    }
}
