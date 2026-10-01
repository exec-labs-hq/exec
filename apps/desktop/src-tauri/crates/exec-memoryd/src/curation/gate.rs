//! Fail-closed interpretation of the L1 triage rubric.

use exec_memory_protocol::JudgeAnswers;
use serde::{Deserialize, Serialize};

use crate::judge::thresholds::{TRIAGE_REUSABLE_TIMES_EVIDENCE_MIN, TRIAGE_SENSITIVE_MAX};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "question", rename_all = "snake_case")]
pub enum GateReason {
    NotAnswered(String),
    TaskNotSucceeded,
    LowReuseOrEvidence,
    Sensitive,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TriageJudgement {
    pub outcome: String,
    pub reusable: f64,
    pub evidence: f64,
    pub sensitive: f64,
    pub scope: String,
    pub domain: Option<String>,
}

/// Validates every answer the gate relies on. Gateway values are clamped at
/// this boundary so malformed probabilities can never turn into a pass.
pub fn evaluate(answers: &JudgeAnswers) -> Result<TriageJudgement, GateReason> {
    let outcome = choice(answers, "outcome")?;
    if !matches!(outcome.as_str(), "succeeded" | "partial") {
        return Err(GateReason::TaskNotSucceeded);
    }

    let reusable = probability(answers, "reusable")?;
    let evidence = probability(answers, "evidence")?;
    let sensitive = probability(answers, "sensitive")?;
    let scope = choice(answers, "scope")?;
    if !matches!(scope.as_str(), "project" | "everywhere") {
        return Err(GateReason::NotAnswered("scope".into()));
    }

    if reusable * evidence < TRIAGE_REUSABLE_TIMES_EVIDENCE_MIN {
        return Err(GateReason::LowReuseOrEvidence);
    }
    if sensitive >= TRIAGE_SENSITIVE_MAX {
        return Err(GateReason::Sensitive);
    }

    Ok(TriageJudgement {
        outcome,
        reusable,
        evidence,
        sensitive,
        scope,
        domain: answers
            .answers
            .get("domain")
            .and_then(|answer| answer.choice.clone()),
    })
}

fn choice(answers: &JudgeAnswers, key: &str) -> Result<String, GateReason> {
    answers
        .answers
        .get(key)
        .and_then(|answer| answer.choice.clone())
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| GateReason::NotAnswered(key.into()))
}

fn probability(answers: &JudgeAnswers, key: &str) -> Result<f64, GateReason> {
    let value = answers
        .answers
        .get(key)
        .and_then(|answer| answer.noul)
        .filter(|value| value.is_finite())
        .ok_or_else(|| GateReason::NotAnswered(key.into()))?;
    Ok(value.clamp(0.0, 1.0))
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use exec_memory_protocol::{Answer, JudgeAnswers};

    use super::{evaluate, GateReason};

    fn answers(outcome: &str, reuse: f64, evidence: f64, sensitive: f64) -> JudgeAnswers {
        let mut items = BTreeMap::new();
        for (key, choice, noul) in [
            ("outcome", Some(outcome), None),
            ("reusable", None, Some(reuse)),
            ("evidence", None, Some(evidence)),
            ("sensitive", None, Some(sensitive)),
            ("scope", Some("project"), None),
        ] {
            items.insert(
                key.into(),
                Answer {
                    choice: choice.map(str::to_string),
                    noul,
                    ..Answer::default()
                },
            );
        }
        JudgeAnswers {
            model: "test".into(),
            answers: items,
            cost_usd: None,
        }
    }

    #[test]
    fn failed_task_never_passes_even_with_high_signals() {
        assert_eq!(
            evaluate(&answers("failed", 1.0, 1.0, 0.0)),
            Err(GateReason::TaskNotSucceeded)
        );
    }

    #[test]
    fn clamps_gateway_probabilities_before_gating() {
        let value = evaluate(&answers("succeeded", 2.0, 2.0, -1.0)).unwrap();
        assert_eq!(
            (value.reusable, value.evidence, value.sensitive),
            (1.0, 1.0, 0.0)
        );
    }

    #[test]
    fn missing_required_answer_fails_closed() {
        let mut value = answers("succeeded", 1.0, 1.0, 0.0);
        value.answers.remove("evidence");
        assert_eq!(
            evaluate(&value),
            Err(GateReason::NotAnswered("evidence".into()))
        );
    }
}
