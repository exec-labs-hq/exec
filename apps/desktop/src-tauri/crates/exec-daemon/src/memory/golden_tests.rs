use std::collections::BTreeMap;

use super::super::golden_metrics::{evaluate_quality, update, Metrics};
use super::*;

#[test]
fn fixture_has_exactly_thirty_pairs() {
    assert_eq!(GoldenSet::embedded().unwrap().pairs.len(), PAIR_COUNT);
}

#[test]
fn pair_diagnostics_include_scores_without_comparison_text() {
    let result = GoldenPairResult {
        id: "pair-1".into(),
        expected: Expected::ActiveSame,
        active_match: true,
        archived_match: false,
        relation: Some("same".into()),
        match_choice: Some("golden-pair-1".into()),
        target_probability: Some(0.9),
        target_margin: Some(0.4),
        relation_choice: Some("same".into()),
        relation_probability: Some(0.8),
    };
    let json = serde_json::to_value(result).unwrap();
    assert_eq!(json["target_probability"], 0.9);
    assert_eq!(json["target_margin"], 0.4);
    assert_eq!(json["relation_probability"], 0.8);
    assert!(json.get("draft").is_none());
    assert!(json.get("existing").is_none());
}

#[test]
fn reports_precision_and_recall_without_dividing_by_zero() {
    let mut metrics = Metrics::default();
    update(&mut metrics, true, true);
    update(&mut metrics, true, false);
    update(&mut metrics, false, true);
    let mut report = ThresholdReport {
        active_match: metrics,
        ..Default::default()
    };
    finalize(&mut report);
    assert_eq!(report.active_match.precision, Some(0.5));
    assert_eq!(report.active_match.recall, Some(0.5));
    assert_eq!(report.archived_match.precision, None);
}

#[test]
fn completed_but_wrong_fixture_is_not_quality_accepted() {
    let mut report = ThresholdReport::default();
    update(&mut report.active_match, true, false);
    finalize(&mut report);

    let quality = evaluate_quality(30, 30, &[], &report);

    assert!(!quality.passed);
    assert!(quality
        .failures
        .iter()
        .any(|failure| failure == "active_match:false_negative"));
}

#[test]
fn exact_fixture_quality_requires_expected_coverage() {
    let report = ThresholdReport::default();

    let quality = evaluate_quality(30, 30, &[], &report);

    assert!(!quality.passed);
    assert!(quality
        .failures
        .iter()
        .any(|failure| failure == "active_match:coverage"));
}

#[test]
fn exact_fixture_quality_accepts_perfect_coverage() {
    let report = ThresholdReport {
        active_match: Metrics {
            true_positive: 14,
            ..Default::default()
        },
        archived_match: Metrics {
            true_positive: 8,
            ..Default::default()
        },
        relation_same: Metrics {
            true_positive: 8,
            ..Default::default()
        },
        relation_replaces: Metrics {
            true_positive: 6,
            ..Default::default()
        },
    };

    assert!(evaluate_quality(30, 30, &[], &report).passed);
}

#[test]
fn requires_the_selected_label_and_margin() {
    let target = SimilarMemory {
        path: None,
        read_ref: None,
        id: "target".into(),
        title: "x".into(),
        first_lines: vec![],
        labels: vec![],
        status: MemoryStatus::Active,
        archived_at: None,
    };
    let mut answer = Answer {
        choice: Some("target".into()),
        confidence: None,
        noul: None,
        score: None,
        probabilities: BTreeMap::new(),
    };
    answer.probabilities.insert("target".into(), 0.8);
    answer.probabilities.insert("none".into(), 0.7);
    let answers = JudgeAnswers {
        model: "test".into(),
        answers: BTreeMap::from([("match".into(), answer)]),
        cost_usd: None,
    };
    assert!(!accepted_match(&answers, &target));
}

#[test]
fn archived_match_uses_its_lower_floor_without_an_active_match_margin() {
    let target = SimilarMemory {
        path: None,
        read_ref: None,
        id: "target".into(),
        title: "x".into(),
        first_lines: vec![],
        labels: vec![],
        status: MemoryStatus::Archived,
        archived_at: Some(1),
    };
    let answer = Answer {
        choice: Some("target".into()),
        confidence: None,
        noul: None,
        score: None,
        probabilities: BTreeMap::from([("target".into(), 0.60), ("none".into(), 0.55)]),
    };
    let answers = JudgeAnswers {
        model: "test".into(),
        answers: BTreeMap::from([("match".into(), answer)]),
        cost_usd: None,
    };

    assert!(accepted_match(&answers, &target));
}
