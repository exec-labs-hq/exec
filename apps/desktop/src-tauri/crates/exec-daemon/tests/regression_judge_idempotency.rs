//! A paid classifier decision is bought at most once, even when the local wait
//! ends before the gateway answers, the response is lost, or the app restarts.
//!
//! `PurchasingGateway` stands in for the real gateway's contract: it buys a
//! decision the first time it sees an `Idempotency-Key` for a user, and replays
//! the recorded answer afterwards. The real gateway is proven separately in
//! `services/api` (delayed responses, lost responses, restarts, concurrent
//! retries and cross-user isolation over a real database).

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use exec_daemon::memory::judge_exec::JudgeExecutor;
use exec_domain::cloud_api::{CloudGateway, Request};
use exec_domain::reliability::ServiceError;
use exec_memory_protocol::{JudgeError, JudgeRequest, QuestionSpec};

/// What the gateway remembers for one user. It outlives any `JudgeExecutor`,
/// which is how a restart of the app is modelled.
#[derive(Default)]
struct Ledger {
    purchases: Mutex<u32>,
    answers: Mutex<HashMap<String, Vec<u8>>>,
    keys: Mutex<Vec<String>>,
}

struct PurchasingGateway {
    ledger: Arc<Ledger>,
    /// How long the gateway works on a decision it has not seen before.
    work: Duration,
    /// When set, the response is lost on the way back after the purchase.
    drop_first_response: Mutex<bool>,
}

impl PurchasingGateway {
    fn new(ledger: &Arc<Ledger>, work: Duration) -> Arc<Self> {
        Arc::new(Self {
            ledger: ledger.clone(),
            work,
            drop_first_response: Mutex::new(false),
        })
    }
}

impl CloudGateway for PurchasingGateway {
    fn send_bytes<'a>(
        &'a self,
        request: Request<'a>,
    ) -> Pin<Box<dyn Future<Output = Result<Vec<u8>, ServiceError>> + Send + 'a>> {
        let key = request
            .headers
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case("idempotency-key"))
            .map(|(_, value)| value.clone());
        Box::pin(async move {
            let Some(key) = key else {
                // No key: every request is its own paid call.
                *self.ledger.purchases.lock().unwrap() += 1;
                return Ok(answer());
            };
            self.ledger.keys.lock().unwrap().push(key.clone());
            if let Some(recorded) = self.ledger.answers.lock().unwrap().get(&key).cloned() {
                return Ok(recorded);
            }
            // Bought when the gateway accepts it, even if the caller leaves.
            *self.ledger.purchases.lock().unwrap() += 1;
            self.ledger.answers.lock().unwrap().insert(key, answer());
            tokio::time::sleep(self.work).await;
            if std::mem::take(&mut *self.drop_first_response.lock().unwrap()) {
                return Err(ServiceError::new("cloud_unavailable", "lost", true));
            }
            Ok(answer())
        })
    }
}

fn answer() -> Vec<u8> {
    br#"{"model":"provider:decide-v1","answers":{"sensitive":{"noul":0.1}},"usage":{"cost_usd":"0.0001"}}"#.to_vec()
}

fn request(state: &str) -> JudgeRequest {
    JudgeRequest {
        rubric_id: "intake".into(),
        rubric_hash: "hash".into(),
        resolved_model: "provider:decide-v1".into(),
        cache_key: "cache".into(),
        state: serde_json::json!({ "draft": state }),
        questions: vec![(
            "sensitive".into(),
            QuestionSpec::Noul {
                instructions: "Is the draft sensitive?".into(),
                criteria: Some(("yes".into(), "no".into())),
            },
        )],
    }
}

fn purchases(ledger: &Ledger) -> u32 {
    *ledger.purchases.lock().unwrap()
}

#[tokio::test]
async fn delayed_response_is_replayed_not_bought_again() {
    let ledger = Arc::new(Ledger::default());
    let slow = PurchasingGateway::new(&ledger, Duration::from_millis(400));
    let first = JudgeExecutor::with_deadline(slow, Duration::from_millis(40));
    assert_eq!(first.run(request("a")).await, Err(JudgeError::Timeout));

    let retry = JudgeExecutor::new(PurchasingGateway::new(&ledger, Duration::ZERO));
    assert!(retry.run(request("a")).await.is_ok());
    assert_eq!(purchases(&ledger), 1, "the retry must not buy again");
}

#[tokio::test]
async fn lost_response_is_replayed_not_bought_again() {
    let ledger = Arc::new(Ledger::default());
    let lossy = PurchasingGateway::new(&ledger, Duration::ZERO);
    *lossy.drop_first_response.lock().unwrap() = true;
    let executor = JudgeExecutor::new(lossy);
    assert_eq!(
        executor.run(request("a")).await,
        Err(JudgeError::Unavailable)
    );
    assert!(executor.run(request("a")).await.is_ok());
    assert_eq!(purchases(&ledger), 1);
}

#[tokio::test]
async fn restart_reuses_the_same_key_without_any_local_state() {
    let ledger = Arc::new(Ledger::default());
    let gateway = PurchasingGateway::new(&ledger, Duration::ZERO);
    JudgeExecutor::new(gateway.clone())
        .run(request("a"))
        .await
        .unwrap();
    // A new executor shares nothing with the first one but the request.
    JudgeExecutor::new(gateway).run(request("a")).await.unwrap();
    assert_eq!(purchases(&ledger), 1);
    let keys = ledger.keys.lock().unwrap();
    assert_eq!(keys[0], keys[1]);
}

#[tokio::test]
async fn a_different_decision_gets_its_own_key_and_is_bought() {
    let ledger = Arc::new(Ledger::default());
    let executor = JudgeExecutor::new(PurchasingGateway::new(&ledger, Duration::ZERO));
    executor.run(request("a")).await.unwrap();
    executor.run(request("b")).await.unwrap();
    let mut rotated = request("a");
    rotated.resolved_model = "provider:decide-v2".into();
    executor.run(rotated).await.unwrap();

    assert_eq!(purchases(&ledger), 3);
    let keys = ledger.keys.lock().unwrap();
    assert_eq!(
        keys.iter().collect::<std::collections::HashSet<_>>().len(),
        3
    );
}

#[tokio::test]
async fn the_key_is_a_valid_opaque_token_that_leaks_no_content() {
    let ledger = Arc::new(Ledger::default());
    let executor = JudgeExecutor::new(PurchasingGateway::new(&ledger, Duration::ZERO));
    executor.run(request("top secret draft")).await.unwrap();
    let key = ledger.keys.lock().unwrap()[0].clone();
    assert!((16..=128).contains(&key.len()), "{key}");
    assert!(key
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || "-_.:".contains(c)));
    assert!(!key.contains("secret"));
}
