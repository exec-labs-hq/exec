//! Gateway contract and error-mapping coverage for memory classifier execution.

use std::collections::VecDeque;
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex};

use exec_daemon::memory::judge_exec::JudgeExecutor;
use exec_domain::cloud_api::{CloudGateway, Request};
use exec_domain::reliability::ServiceError;
use exec_memory_protocol::{JudgeError, JudgeRequest, QuestionSpec};

#[derive(Debug)]
struct CapturedRequest {
    method: String,
    segments: Vec<String>,
    body: Option<serde_json::Value>,
}

struct FakeGateway {
    responses: Mutex<VecDeque<Result<Vec<u8>, ServiceError>>>,
    requests: Mutex<Vec<CapturedRequest>>,
}

impl FakeGateway {
    fn new(responses: Vec<Result<Vec<u8>, ServiceError>>) -> Self {
        Self {
            responses: Mutex::new(responses.into()),
            requests: Mutex::new(vec![]),
        }
    }

    fn requests(&self) -> Vec<CapturedRequest> {
        self.requests
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .drain(..)
            .collect()
    }
}

impl CloudGateway for FakeGateway {
    fn send_bytes<'a>(
        &'a self,
        request: Request<'a>,
    ) -> Pin<Box<dyn Future<Output = Result<Vec<u8>, ServiceError>> + Send + 'a>> {
        self.requests
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .push(CapturedRequest {
                method: request.method.to_string(),
                segments: request.segments.iter().map(ToString::to_string).collect(),
                body: request.body,
            });
        let response = self
            .responses
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .pop_front()
            .expect("configured response");
        Box::pin(async move { response })
    }
}

fn request() -> JudgeRequest {
    JudgeRequest {
        rubric_id: "intake".into(),
        rubric_hash: "hash".into(),
        resolved_model: "provider:decide-v1".into(),
        cache_key: "cache".into(),
        state: serde_json::json!({"draft": "redacted"}),
        questions: vec![(
            "sensitive".into(),
            QuestionSpec::Noul {
                instructions: "Is the draft sensitive?".into(),
                criteria: Some(("yes".into(), "no".into())),
            },
        )],
    }
}

#[tokio::test]
async fn resolves_the_alias_and_posts_a_typed_decision() {
    let gateway = Arc::new(FakeGateway::new(vec![
        Ok(br#"{"models":[],"aliases":{"decide":"provider:decide-v1"}}"#.to_vec()),
        Ok(br#"{"model":"provider:decide-v1","answers":{"sensitive":{"noul":0.1,"confidence":0.9}},"usage":{"cost_usd":"0.0001"}}"#.to_vec()),
    ]));
    let executor = JudgeExecutor::new(gateway.clone());

    assert_eq!(
        executor.resolved_model().await.unwrap(),
        "provider:decide-v1"
    );
    let answer = executor.run(request()).await.unwrap();
    assert_eq!(answer.model, "provider:decide-v1");
    assert_eq!(answer.cost_usd.as_deref(), Some("0.0001"));

    let requests = gateway.requests();
    assert_eq!(requests.len(), 2);
    assert_eq!(requests[0].method, "GET");
    assert_eq!(requests[0].segments, ["v1", "inference", "models"]);
    assert_eq!(requests[1].method, "POST");
    assert_eq!(requests[1].segments, ["v1", "inference", "decisions"]);
    assert_eq!(
        requests[1].body.as_ref().unwrap()["model"],
        "provider:decide-v1"
    );
    assert_eq!(
        requests[1].body.as_ref().unwrap()["questions"]["sensitive"]["type"],
        "noul"
    );
}

#[tokio::test]
async fn maps_gateway_failures_without_retrying_a_paid_call() {
    let cases = [
        ("signed_out", false, JudgeError::SignedOut),
        ("rate_limited", true, JudgeError::RateLimited),
        ("inference_unavailable", true, JudgeError::Unavailable),
        (
            "invalid_request",
            false,
            JudgeError::Invalid("invalid_request".into()),
        ),
    ];
    for (code, retryable, expected) in cases {
        let gateway = Arc::new(FakeGateway::new(vec![Err(ServiceError::new(
            code, "safe", retryable,
        ))]));
        let executor = JudgeExecutor::new(gateway.clone());
        assert_eq!(executor.run(request()).await.unwrap_err(), expected);
        assert_eq!(
            gateway.requests().len(),
            1,
            "a failed call is never retried"
        );
    }
}

#[tokio::test]
async fn alias_rotation_uses_the_new_target_for_cache_identity_and_dispatch() {
    let gateway = Arc::new(FakeGateway::new(vec![
        Ok(br#"{"aliases":{"decide":"provider:decide-v1"}}"#.to_vec()),
        Ok(br#"{"aliases":{"decide":"provider:decide-v2"}}"#.to_vec()),
        Ok(br#"{"model":"provider:decide-v2","answers":{"sensitive":{"noul":0.1}}}"#.to_vec()),
    ]));
    let executor = JudgeExecutor::with_timing(
        gateway.clone(),
        std::time::Duration::from_secs(12),
        std::time::Duration::ZERO,
    );

    assert_eq!(
        executor.resolved_model().await.unwrap(),
        "provider:decide-v1"
    );
    let rotated = executor.resolved_model().await.unwrap();
    assert_eq!(rotated, "provider:decide-v2");
    let mut decision = request();
    decision.resolved_model = rotated;
    assert_eq!(
        executor.run(decision).await.unwrap().model,
        "provider:decide-v2"
    );

    let requests = gateway.requests();
    assert_eq!(requests.len(), 3);
    assert_eq!(
        requests[2].body.as_ref().unwrap()["model"],
        "provider:decide-v2"
    );
}

#[tokio::test]
async fn a_backlog_of_passes_asks_the_gateway_once_per_ttl_and_never_remembers_a_failure() {
    let gateway = Arc::new(FakeGateway::new(vec![
        Err(ServiceError::new("unavailable", "safe", true)),
        Ok(br#"{"aliases":{"decide":"provider:decide-v1"}}"#.to_vec()),
    ]));
    let executor = JudgeExecutor::new(gateway.clone());

    assert!(executor.resolved_model().await.is_err());
    for _ in 0..40 {
        assert_eq!(
            executor.resolved_model().await.unwrap(),
            "provider:decide-v1"
        );
    }
    let requests = gateway.requests();
    assert_eq!(
        requests.len(),
        2,
        "one failed attempt, then one fetch for 40 passes"
    );
    assert!(requests
        .iter()
        .all(|r| r.segments == ["v1", "inference", "models"]));
}

const DECISION: &[u8] =
    br#"{"model":"provider:decide-v1","answers":{"sensitive":{"noul":0.1,"confidence":0.9}}}"#;

/// Regression: after a restart the memory backlog sent decisions as fast as it could, used a
/// person's whole per-minute inference allowance, and got refused. Background decisions are spaced.
#[tokio::test(start_paused = true)]
async fn background_decisions_are_spaced_so_they_leave_room_for_chat_and_voice() {
    let gateway = Arc::new(FakeGateway::new(vec![
        Ok(DECISION.to_vec()),
        Ok(DECISION.to_vec()),
        Ok(DECISION.to_vec()),
    ]));
    let executor = JudgeExecutor::paced(gateway);
    let start = tokio::time::Instant::now();

    executor.run(request()).await.unwrap();
    assert!(
        start.elapsed().is_zero(),
        "the first decision is not delayed"
    );
    executor.run(request()).await.unwrap();
    executor.run(request()).await.unwrap();

    // Three decisions take at least two spacing steps, never a burst.
    assert!(start.elapsed() >= std::time::Duration::from_secs(6));
}

#[tokio::test(start_paused = true)]
async fn an_unpaced_executor_is_not_delayed() {
    let gateway = Arc::new(FakeGateway::new(vec![
        Ok(DECISION.to_vec()),
        Ok(DECISION.to_vec()),
    ]));
    let executor = JudgeExecutor::new(gateway);
    let start = tokio::time::Instant::now();
    executor.run(request()).await.unwrap();
    executor.run(request()).await.unwrap();
    assert!(start.elapsed().is_zero());
}
