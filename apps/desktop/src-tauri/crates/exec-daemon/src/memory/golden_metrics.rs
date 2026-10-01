//! Pure precision and recall accounting for the live golden evaluator.

use serde::Serialize;

use super::golden::Expected;

/// A quality-gated run accepts only an exact match against the version-1 fixture.
pub const QUALITY_POLICY: &str = "exact_fixture_v1";

const EXPECTED_POSITIVES: [(&str, u32); 4] = [
    ("active_match", 14),
    ("archived_match", 8),
    ("relation_same", 8),
    ("relation_replaces", 6),
];

#[derive(Debug, Default, Serialize)]
pub struct ThresholdReport {
    pub active_match: Metrics,
    pub archived_match: Metrics,
    pub relation_same: Metrics,
    pub relation_replaces: Metrics,
}

#[derive(Debug, Default, Serialize)]
pub struct Metrics {
    pub true_positive: u32,
    pub false_positive: u32,
    pub false_negative: u32,
    pub precision: Option<f64>,
    pub recall: Option<f64>,
}

/// Explicit outcome for the live evaluator, separate from transport success.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct QualityAcceptance {
    pub policy: String,
    pub passed: bool,
    pub failures: Vec<String>,
}

pub(crate) fn record(
    thresholds: &mut ThresholdReport,
    expected: Expected,
    active_match: bool,
    archived_match: bool,
    relation: Option<&str>,
) {
    update(
        &mut thresholds.active_match,
        matches!(expected, Expected::ActiveSame | Expected::ActiveReplaces),
        active_match,
    );
    update(
        &mut thresholds.archived_match,
        matches!(expected, Expected::ArchivedSame),
        archived_match,
    );
    update(
        &mut thresholds.relation_same,
        matches!(expected, Expected::ActiveSame),
        relation == Some("same"),
    );
    update(
        &mut thresholds.relation_replaces,
        matches!(expected, Expected::ActiveReplaces),
        relation == Some("replaces"),
    );
}

pub(crate) fn update(metrics: &mut Metrics, expected: bool, actual: bool) {
    match (expected, actual) {
        (true, true) => metrics.true_positive += 1,
        (false, true) => metrics.false_positive += 1,
        (true, false) => metrics.false_negative += 1,
        (false, false) => {}
    }
}

pub(crate) fn finalize(thresholds: &mut ThresholdReport) {
    for metrics in [
        &mut thresholds.active_match,
        &mut thresholds.archived_match,
        &mut thresholds.relation_same,
        &mut thresholds.relation_replaces,
    ] {
        let predicted = metrics.true_positive + metrics.false_positive;
        let expected = metrics.true_positive + metrics.false_negative;
        metrics.precision =
            (predicted > 0).then(|| metrics.true_positive as f64 / predicted as f64);
        metrics.recall = (expected > 0).then(|| metrics.true_positive as f64 / expected as f64);
    }
}

/// A passing golden run must complete every pair with no false positives or negatives.
pub(crate) fn evaluate_quality(
    pair_count: usize,
    completed_pairs: usize,
    failed_pairs: &[String],
    thresholds: &ThresholdReport,
) -> QualityAcceptance {
    let mut failures = Vec::new();
    if completed_pairs != pair_count {
        failures.push("incomplete_pairs".into());
    }
    if !failed_pairs.is_empty() {
        failures.push("request_failures".into());
    }
    for ((name, expected_positives), metrics) in EXPECTED_POSITIVES.into_iter().zip([
        &thresholds.active_match,
        &thresholds.archived_match,
        &thresholds.relation_same,
        &thresholds.relation_replaces,
    ]) {
        if metrics.true_positive + metrics.false_negative != expected_positives {
            failures.push(format!("{name}:coverage"));
        }
        if metrics.false_positive > 0 {
            failures.push(format!("{name}:false_positive"));
        }
        if metrics.false_negative > 0 {
            failures.push(format!("{name}:false_negative"));
        }
    }
    QualityAcceptance {
        policy: QUALITY_POLICY.into(),
        passed: failures.is_empty(),
        failures,
    }
}
