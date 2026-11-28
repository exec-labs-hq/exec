//! Bounded execution of memoryd classifier steps through the authenticated
//! cloud gateway.
//!
//! This module never retries a paid decision request itself. Every request
//! carries an idempotency key derived from its exact content, so a later
//! attempt for the same decision (after a local timeout, a lost response, or an
//! app restart) is answered from the gateway's record instead of buying the
//! decision again. The gateway scopes keys to the signed-in user.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

use super::alias_cache::{self, AliasCache};
use super::judge_pace::Pacer;
use exec_domain::cloud_api::{send, CloudGateway, Request};
use exec_domain::reliability::ServiceError;
use exec_memory_protocol::{Answer, JudgeAnswers, JudgeError, JudgeRequest, QuestionSpec};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

pub(super) const DECISION_TIMEOUT: Duration = Duration::from_secs(12);
const DECIDE_ALIAS: &str = "decide";
const IDEMPOTENCY_HEADER: &str = "Idempotency-Key";
const IDEMPOTENCY_PREFIX: &str = "exec-decide-v1-";

pub struct JudgeExecutor {
    pub(super) gateway: Arc<dyn CloudGateway>,
    pub(super) deadline: Duration,
    pub(super) alias: AliasCache,
    pub(super) pacer: Pacer,
}

impl JudgeExecutor {
    pub fn new(gateway: Arc<dyn CloudGateway>) -> Arc<Self> {
        Self::with_deadline(gateway, DECISION_TIMEOUT)
    }

    /// The deadline is how long this side waits, not how long the gateway
    /// works: a call that outlives it still completes and is replayed later.
    pub fn with_deadline(gateway: Arc<dyn CloudGateway>, deadline: Duration) -> Arc<Self> {
        Self::with_timing(gateway, deadline, alias_cache::DEFAULT_TTL)
    }

    /// A zero `alias_ttl` revalidates on every call.
    pub fn with_timing(
        gateway: Arc<dyn CloudGateway>,
        deadline: Duration,
        alias_ttl: Duration,
    ) -> Arc<Self> {
        Arc::new(Self {
            gateway,
            deadline,
            alias: AliasCache::new(alias_ttl),
            pacer: Pacer::new(Duration::ZERO, Duration::ZERO),
        })
    }

    /// Revalidates the alias before cache lookup, at most once per `alias_ttl`, so a server-side
    /// model change is adopted within that window. Failures are never remembered.
    pub async fn resolved_model(&self) -> Result<String, JudgeError> {
        if let Some(model) = self.alias.fresh() {
            return Ok(model);
        }
        let request = Request::get(&["v1", "inference", "models"]);
        let response =
            within_deadline(self.deadline, send::<WireModels>(&*self.gateway, request)).await?;
        let model = response
            .aliases
            .get(DECIDE_ALIAS)
            .filter(|model| !model.is_empty())
            .cloned()
            .ok_or_else(|| JudgeError::Invalid("missing decide alias".into()))?;
        self.alias.remember(&model);
        Ok(model)
    }

    pub async fn run(&self, request: JudgeRequest) -> Result<JudgeAnswers, JudgeError> {
        if request.resolved_model.trim().is_empty() {
            return Err(JudgeError::Invalid("missing resolved model".into()));
        }
        let body = json!({
            "model": request.resolved_model,
            "state": request.state,
            "questions": questions_wire(&request.questions)?,
        });
        let headers = [(IDEMPOTENCY_HEADER, idempotency_key(&body)?)];
        self.pacer.wait_turn().await?;
        let request = Request::post(&["v1", "inference", "decisions"], body)
            .map_err(|_| JudgeError::Invalid("encode".into()))?
            .with_headers(&headers);
        let response = within_deadline(
            self.deadline,
            send::<WireDecisions>(&*self.gateway, request),
        )
        .await?;
        from_wire(response)
    }
}

/// Names one decision by its content: the same model, state and questions give
/// the same key on every attempt and after every restart, and any change gives
/// a new one. Nothing is stored locally, so a crash cannot lose the key.
fn idempotency_key(body: &Value) -> Result<String, JudgeError> {
    let encoded = serde_json::to_vec(body).map_err(|_| JudgeError::Invalid("encode".into()))?;
    let digest: String = Sha256::digest(encoded)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    Ok(format!("{IDEMPOTENCY_PREFIX}{digest}"))
}

async fn within_deadline<T>(
    deadline: Duration,
    future: impl std::future::Future<Output = Result<T, ServiceError>>,
) -> Result<T, JudgeError> {
    match tokio::time::timeout(deadline, future).await {
        Err(_) => Err(JudgeError::Timeout),
        Ok(Err(error)) => Err(map_service_error(error)),
        Ok(Ok(value)) => Ok(value),
    }
}

fn questions_wire(questions: &[(String, QuestionSpec)]) -> Result<Map<String, Value>, JudgeError> {
    if questions.is_empty() || questions.len() > 16 {
        return Err(JudgeError::Invalid("question count".into()));
    }
    let mut out = Map::new();
    for (key, question) in questions {
        if key.is_empty() || out.contains_key(key) {
            return Err(JudgeError::Invalid("question key".into()));
        }
        let value = match question {
            QuestionSpec::Noul {
                instructions,
                criteria,
            } => {
                let criteria = criteria
                    .as_ref()
                    .map(|(yes, no)| json!({ "true": yes, "false": no }))
                    .unwrap_or(Value::Null);
                json!({ "type": "noul", "instructions": instructions, "criteria": criteria })
            }
            QuestionSpec::Choice {
                instructions,
                labels,
            } => json!({ "type": "choice", "instructions": instructions, "criteria": labels }),
            QuestionSpec::Score {
                instructions,
                levels,
            } => json!({ "type": "score", "instructions": instructions, "criteria": levels }),
        };
        out.insert(key.clone(), value);
    }
    Ok(out)
}

fn map_service_error(error: ServiceError) -> JudgeError {
    match error.code.as_str() {
        "signed_out" | "unauthorized" | "no_session" => JudgeError::SignedOut,
        "rate_limited" | "usage_limit_reached" => JudgeError::RateLimited,
        // Another attempt for this same decision is still running; waiting and
        // trying again replays its answer.
        "idempotency_in_progress" => JudgeError::Unavailable,
        "inference_timeout" | "timeout" => JudgeError::Timeout,
        "invalid_request"
        | "model_not_allowed"
        | "not_supported"
        | "request_too_large"
        | "idempotency_key_reuse"
        // An earlier attempt may already have been bought and its outcome is
        // unknown. The gateway will not buy it again, so this job fails on its
        // own with a visible code instead of retrying, and it does not count
        // toward the circuit breaker that pauses every other job.
        | "idempotency_outcome_unknown"
        | "cloud_response_invalid" => JudgeError::Invalid(error.code),
        _ if error.retryable => JudgeError::Unavailable,
        _ => JudgeError::Invalid(error.code),
    }
}

#[derive(Deserialize)]
struct WireModels {
    aliases: BTreeMap<String, String>,
}

#[derive(Deserialize)]
struct WireDecisions {
    model: String,
    answers: BTreeMap<String, WireAnswer>,
    #[serde(default)]
    usage: WireUsage,
}

#[derive(Default, Deserialize)]
struct WireUsage {
    #[serde(default, rename = "cost_usd")]
    cost_usd: String,
}

#[derive(Deserialize)]
struct WireAnswer {
    #[serde(default)]
    choice: String,
    noul: Option<f64>,
    score: Option<f64>,
    confidence: Option<f64>,
    #[serde(default)]
    probabilities: BTreeMap<String, f64>,
}

fn from_wire(wire: WireDecisions) -> Result<JudgeAnswers, JudgeError> {
    if wire.model.trim().is_empty() {
        return Err(JudgeError::Invalid("missing model".into()));
    }
    let mut answers = BTreeMap::new();
    for (key, answer) in wire.answers {
        valid_optional(answer.noul)?;
        valid_optional(answer.score)?;
        valid_optional(answer.confidence)?;
        if answer
            .probabilities
            .values()
            .any(|value| !value.is_finite() || !(0.0..=1.0).contains(value))
        {
            return Err(JudgeError::Invalid("invalid probability".into()));
        }
        answers.insert(
            key,
            Answer {
                choice: (!answer.choice.is_empty()).then_some(answer.choice),
                noul: answer.noul,
                score: answer.score,
                confidence: answer.confidence,
                probabilities: answer.probabilities,
            },
        );
    }
    Ok(JudgeAnswers {
        model: wire.model,
        answers,
        cost_usd: (!wire.usage.cost_usd.is_empty()).then_some(wire.usage.cost_usd),
    })
}

fn valid_optional(value: Option<f64>) -> Result<(), JudgeError> {
    if value.is_some_and(|value| !value.is_finite() || !(0.0..=1.0).contains(&value)) {
        return Err(JudgeError::Invalid("invalid confidence".into()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn service_errors_use_stable_judge_categories() {
        assert_eq!(
            map_service_error(ServiceError::new("signed_out", "", false)),
            JudgeError::SignedOut
        );
        assert_eq!(
            map_service_error(ServiceError::new("rate_limited", "", true)),
            JudgeError::RateLimited
        );
        assert_eq!(
            map_service_error(ServiceError::new("inference_unavailable", "", true)),
            JudgeError::Unavailable
        );
        assert_eq!(
            map_service_error(ServiceError::new("idempotency_in_progress", "", true)),
            JudgeError::Unavailable,
            "an attempt still running is retried later, never treated as a failure"
        );
        assert_eq!(
            map_service_error(ServiceError::new("idempotency_key_reuse", "", false)),
            JudgeError::Invalid("idempotency_key_reuse".into())
        );
        // Whatever the retryable flag says, an unknown outcome is never retried.
        for retryable in [false, true] {
            assert_eq!(
                map_service_error(ServiceError::new(
                    "idempotency_outcome_unknown",
                    "",
                    retryable
                )),
                JudgeError::Invalid("idempotency_outcome_unknown".into())
            );
        }
        assert_eq!(
            map_service_error(ServiceError::new("invalid_request", "", false)),
            JudgeError::Invalid("invalid_request".into())
        );
    }
}
