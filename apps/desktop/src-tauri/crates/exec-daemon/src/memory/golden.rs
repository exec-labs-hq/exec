//! Explicit-only evaluation of the semantic-match thresholds against 30 pairs.

use chrono::Utc;
use exec_memory_protocol::{
    Answer, JudgeAnswers, MemoryDraft, MemoryScopeKind, MemoryStatus, RawDraft, SimilarMemory,
};
use serde::{Deserialize, Serialize};

use exec_memoryd::judge::{rubrics, thresholds};

use super::golden_metrics::{
    evaluate_quality, finalize, record, QualityAcceptance, ThresholdReport,
};
use super::judge_exec::JudgeExecutor;

const PAIR_COUNT: usize = 30;

#[derive(Debug, Deserialize)]
pub struct GoldenSet {
    version: u32,
    pairs: Vec<GoldenPair>,
}

#[derive(Debug, Deserialize)]
struct GoldenPair {
    id: String,
    expected: Expected,
    draft: String,
    existing: String,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Expected {
    ActiveSame,
    ActiveReplaces,
    Unrelated,
    ArchivedSame,
}

#[derive(Debug, Default, Serialize)]
pub struct GoldenReport {
    pub version: u32,
    pub generated_at_unix: i64,
    pub resolved_model: Option<String>,
    pub pairs: usize,
    pub completed_pairs: usize,
    pub classifier_calls: usize,
    pub failed_pairs: Vec<String>,
    pub pair_results: Vec<GoldenPairResult>,
    pub thresholds: ThresholdReport,
    pub quality: QualityAcceptance,
}

/// Scores and decisions only; neither side of a comparison is copied to a report.
#[derive(Debug, Serialize)]
pub struct GoldenPairResult {
    pub id: String,
    expected: Expected,
    active_match: bool,
    archived_match: bool,
    relation: Option<String>,
    match_choice: Option<String>,
    target_probability: Option<f64>,
    target_margin: Option<f64>,
    relation_choice: Option<String>,
    relation_probability: Option<f64>,
}

impl GoldenSet {
    pub fn embedded() -> Result<Self, String> {
        let set: Self = serde_json::from_str(include_str!(
            "../../../exec-memoryd/tests/golden/judge_pairs.json"
        ))
        .map_err(|_| "golden fixture is invalid".to_string())?;
        if set.version != 1 || set.pairs.len() != PAIR_COUNT {
            return Err("golden fixture must contain exactly 30 version-1 pairs".into());
        }
        Ok(set)
    }
}

/// Runs only when a caller explicitly constructs a `JudgeExecutor` and invokes
/// this function. Tests exercise the scoring helpers, never this network path.
pub async fn run(executor: &JudgeExecutor, set: &GoldenSet) -> GoldenReport {
    let mut report = GoldenReport {
        version: set.version,
        generated_at_unix: Utc::now().timestamp(),
        pairs: set.pairs.len(),
        ..Default::default()
    };
    let model = match executor.resolved_model().await {
        Ok(model) => model,
        Err(_) => {
            report.failed_pairs = set.pairs.iter().map(|pair| pair.id.clone()).collect();
            finalize_report(&mut report);
            return report;
        }
    };
    report.resolved_model = Some(model.clone());
    for pair in &set.pairs {
        match evaluate_pair(executor, pair, &model).await {
            Ok(prediction) => {
                report.completed_pairs += 1;
                report.classifier_calls += prediction.calls;
                record(
                    &mut report.thresholds,
                    pair.expected,
                    prediction.active_match,
                    prediction.archived_match,
                    prediction.relation.as_deref(),
                );
                report.pair_results.push(GoldenPairResult {
                    id: pair.id.clone(),
                    expected: pair.expected,
                    active_match: prediction.active_match,
                    archived_match: prediction.archived_match,
                    relation: prediction.relation,
                    match_choice: prediction.match_choice,
                    target_probability: prediction.target_probability,
                    target_margin: prediction.target_margin,
                    relation_choice: prediction.relation_choice,
                    relation_probability: prediction.relation_probability,
                });
            }
            Err(_) => report.failed_pairs.push(pair.id.clone()),
        }
    }
    finalize_report(&mut report);
    report
}

fn finalize_report(report: &mut GoldenReport) {
    finalize(&mut report.thresholds);
    report.quality = evaluate_quality(
        report.pairs,
        report.completed_pairs,
        &report.failed_pairs,
        &report.thresholds,
    );
}

#[derive(Default)]
struct Prediction {
    active_match: bool,
    archived_match: bool,
    relation: Option<String>,
    match_choice: Option<String>,
    target_probability: Option<f64>,
    target_margin: Option<f64>,
    relation_choice: Option<String>,
    relation_probability: Option<f64>,
    calls: usize,
}

async fn evaluate_pair(
    executor: &JudgeExecutor,
    pair: &GoldenPair,
    model: &str,
) -> Result<Prediction, ()> {
    let draft = draft(&pair.draft)?;
    let existing = existing(pair);
    let request = rubrics::intake(&draft, std::slice::from_ref(&existing), &[], model).ok_or(())?;
    let answers = executor.run(request).await.map_err(|_| ())?;
    let matched = accepted_match(&answers, &existing);
    let mut prediction = Prediction {
        calls: 1,
        match_choice: answers
            .answers
            .get("match")
            .and_then(|answer| answer.choice.clone()),
        target_probability: answers
            .answers
            .get("match")
            .and_then(|answer| confidence(answer, &existing.id)),
        target_margin: answers
            .answers
            .get("match")
            .map(|answer| margin(answer, &existing.id)),
        ..Default::default()
    };
    match existing.status {
        MemoryStatus::Active => prediction.active_match = matched,
        MemoryStatus::Archived => prediction.archived_match = matched,
        MemoryStatus::Superseded => {}
    }
    if prediction.active_match {
        let request = rubrics::relation(&draft, &existing, model);
        let answers = executor.run(request).await.map_err(|_| ())?;
        prediction.calls += 1;
        prediction.relation = accepted_relation(&answers);
        if let Some(answer) = answers.answers.get("relation") {
            prediction.relation_choice = answer.choice.clone();
            prediction.relation_probability = answer
                .choice
                .as_deref()
                .and_then(|choice| confidence(answer, choice));
        }
    }
    Ok(prediction)
}

fn draft(value: &str) -> Result<MemoryDraft, ()> {
    MemoryDraft::tidy(RawDraft {
        title: value.chars().take(80).collect(),
        lines: vec![value.into()],
        labels: vec!["golden".into()],
        applies_when: None,
        refs: vec![],
        scope_kind: MemoryScopeKind::UserGlobal,
        scope_id: None,
    })
    .map_err(|_| ())
}

fn existing(pair: &GoldenPair) -> SimilarMemory {
    SimilarMemory {
        path: None,
        read_ref: None,
        id: format!("golden-{}", pair.id),
        title: pair.existing.chars().take(80).collect(),
        first_lines: vec![pair.existing.clone()],
        labels: vec!["golden".into()],
        status: match pair.expected {
            Expected::ArchivedSame => MemoryStatus::Archived,
            _ => MemoryStatus::Active,
        },
        archived_at: matches!(pair.expected, Expected::ArchivedSame).then_some(1),
    }
}

fn accepted_match(answers: &JudgeAnswers, existing: &SimilarMemory) -> bool {
    let Some(answer) = answers.answers.get("match") else {
        return false;
    };
    answer.choice.as_deref() == Some(existing.id.as_str())
        && confidence(answer, &existing.id)
            .is_some_and(|value| value >= match_threshold(existing.status))
        && (existing.status == MemoryStatus::Archived
            || margin(answer, &existing.id) >= thresholds::MATCH_MARGIN_MIN)
}

fn accepted_relation(answers: &JudgeAnswers) -> Option<String> {
    let answer = answers.answers.get("relation")?;
    let choice = answer.choice.as_deref()?;
    (confidence(answer, choice)? >= thresholds::RELATION_MIN).then(|| choice.to_string())
}

fn match_threshold(status: MemoryStatus) -> f64 {
    if status == MemoryStatus::Archived {
        thresholds::MATCH_ARCHIVED_MIN
    } else {
        thresholds::MATCH_ACTIVE_MIN
    }
}

fn confidence(answer: &Answer, label: &str) -> Option<f64> {
    answer
        .probabilities
        .get(label)
        .copied()
        .or(answer.confidence)
        .filter(|value| value.is_finite() && (0.0..=1.0).contains(value))
}

fn margin(answer: &Answer, label: &str) -> f64 {
    let Some(chosen) = confidence(answer, label) else {
        return 0.0;
    };
    let runner_up = answer
        .probabilities
        .iter()
        .filter(|(key, _)| key.as_str() != label)
        .filter_map(|(_, value)| (*value).is_finite().then_some(*value))
        .fold(0.0_f64, f64::max);
    chosen - runner_up
}

#[cfg(test)]
#[path = "golden_tests.rs"]
mod tests;
