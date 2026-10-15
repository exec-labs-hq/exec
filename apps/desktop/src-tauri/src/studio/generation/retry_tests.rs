#![allow(clippy::unwrap_used, clippy::expect_used)]
//! `at` passthrough and the retry start (contracts 13.9), over a fake `Reads` seam (the real
//! begin needs an AppHandle). The fake records every call so the exact reads are asserted.
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};

use super::catalog::{Catalog, Loaded, Saved};
use super::fences::BoxFuture;
use super::reads::{resolve, source, Reads};
use super::request::{begin_args, host_request, parse, Start};
use crate::studio::deadline::Deadline;

pub(in crate::studio) fn deadline() -> Deadline {
    Deadline(Instant::now() + Duration::from_secs(30))
}

pub(in crate::studio) fn raw() -> Value {
    json!({"default":"m:default","models":[
        {"ref":"m:default","modes":["create","edit"],"max_refs":2,"params":{
            "resolution":{"type":"enum","values":["1K","2K"],"default":"2K"}}},
        {"ref":"m:other","modes":["create"],"max_refs":0,"params":{}}]})
}

#[derive(Default)]
pub(in crate::studio) struct FakeReads {
    pub(in crate::studio) calls: Mutex<Vec<String>>,
    pub(in crate::studio) source: Mutex<Option<Result<Value, ServiceError>>>,
    pub(in crate::studio) models: Mutex<Option<Value>>,
}
impl Reads for FakeReads {
    fn retry_source(
        &self,
        failed: &str,
        _: Deadline,
    ) -> BoxFuture<'_, Result<Value, ServiceError>> {
        self.calls
            .lock()
            .unwrap()
            .push(format!("retry_source:{failed}"));
        let reply = self.source.lock().unwrap().clone().unwrap();
        Box::pin(async move { reply })
    }
    fn catalog(&self, _: Deadline) -> BoxFuture<'_, Result<Loaded, ServiceError>> {
        self.calls.lock().unwrap().push("catalog".into());
        let raw = self.models.lock().unwrap().clone().unwrap_or_else(raw);
        let catalog: Catalog = serde_json::from_value(raw.clone()).unwrap();
        Box::pin(async move { Ok(Loaded { catalog, raw }) })
    }
    fn saved(&self, _: Deadline) -> BoxFuture<'_, Result<Saved, ServiceError>> {
        self.calls.lock().unwrap().push("saved".into());
        Box::pin(async {
            Ok(Saved {
                model: Some("m:other".into()),
                params: Default::default(),
            })
        })
    }
}

pub(in crate::studio) fn recorded(model: Value, params: Value) -> Value {
    json!({"request":{"prompt":"sunrise","count":2,"model":model,"params":params,
        "refs":["n1"],"mode":"edit","group":"g1"},"total":2,
        "actor":"person:other","clientId":"other-client","runId":"other-run"})
}

pub(in crate::studio) fn reads_with(source: Result<Value, ServiceError>) -> Arc<FakeReads> {
    let reads = Arc::new(FakeReads::default());
    *reads.source.lock().unwrap() = Some(source);
    reads
}

#[test]
fn exactly_one_of_request_and_retry_of_starts_a_generation() {
    assert!(matches!(
        Start::from_parts(Some(json!({"prompt":"x"})), None),
        Ok(Start::Fresh(_))
    ));
    assert!(matches!(
        Start::from_parts(None, Some("gen_1".into())),
        Ok(Start::Retry(_))
    ));
    for (request, retry) in [
        (Some(json!({"prompt":"x"})), Some("gen_1".to_owned())),
        (None, None),
        (None, Some(String::new())),
    ] {
        let error = Start::from_parts(request, retry).err().unwrap();
        assert_eq!(error.code, "invalid_request");
        assert!(!error.retryable);
    }
}

#[tokio::test]
async fn a_fresh_request_with_at_reaches_the_host_unchanged_and_exact() {
    let request =
        json!({"prompt":"sunrise","at":{"x":10,"y":-2.5},"refs":["n1"],"model":"m:default"});
    let reads = FakeReads::default();
    let parsed = source(&reads, &Start::Fresh(request.clone()), deadline())
        .await
        .unwrap();
    let resolved = resolve(&reads, &parsed, deadline()).await.unwrap();
    let host = host_request(&request, &parsed, &resolved);
    assert_eq!(host["at"], json!({"x":10,"y":-2.5}));
    assert_eq!(host["refs"], json!(["n1"]));
    assert!(
        host.get("target").is_none() && host.get("near").is_none() && host.get("group").is_none()
    );
    let plain = json!({"prompt":"sunrise"});
    let (wire, count) = parse(&plain).unwrap();
    let parsed = super::request::Parsed {
        wire,
        count,
        retry_of: None,
    };
    assert!(host_request(&plain, &parsed, &resolved).get("at").is_none());
}

#[tokio::test]
async fn a_retry_reads_the_record_revalidates_against_the_fresh_catalog_and_sends_no_request() {
    let reads = reads_with(Ok(recorded(json!("m:default"), json!({"resolution":"1K"}))));
    let parsed = source(&*reads, &Start::Retry("gen_a".into()), deadline())
        .await
        .unwrap();
    assert_eq!(parsed.retry_of.as_deref(), Some("gen_a"));
    assert_eq!(parsed.count, 2);
    let resolved = resolve(&*reads, &parsed, deadline()).await.unwrap();
    assert_eq!(resolved.model, "m:default");
    assert_eq!(resolved.params["resolution"], "1K");
    assert_eq!(
        *reads.calls.lock().unwrap(),
        ["retry_source:gen_a", "catalog"],
        "no saved read"
    );
    let identity = json!({"clientId":"caller-client"});
    let begin = begin_args(
        "gen_b",
        parsed.retry_of.as_deref(),
        None,
        "person:me".into(),
        &identity,
    );
    assert_eq!(
        begin,
        json!({"generationId":"gen_b","retryOf":"gen_a","actor":"person:me","clientId":"caller-client"})
    );
    let run = begin_args(
        "gen_b",
        Some("gen_a"),
        None,
        "agent:r1".into(),
        &json!({"runId":"r1"}),
    );
    assert_eq!(
        run,
        json!({"generationId":"gen_b","retryOf":"gen_a","actor":"agent:r1","runId":"r1"})
    );
}

#[tokio::test]
async fn an_unavailable_recorded_model_or_bad_params_never_fall_back_to_another_paid_model() {
    let gone = reads_with(Ok(recorded(json!("m:gone"), json!({}))));
    let parsed = source(&*gone, &Start::Retry("gen_a".into()), deadline())
        .await
        .unwrap();
    let error = resolve(&*gone, &parsed, deadline()).await.err().unwrap();
    assert_eq!(error.code, "model_not_allowed");
    let bad = reads_with(Ok(recorded(json!("m:default"), json!({"resolution":"8K"}))));
    let parsed = source(&*bad, &Start::Retry("gen_a".into()), deadline())
        .await
        .unwrap();
    assert_eq!(
        resolve(&*bad, &parsed, deadline())
            .await
            .err()
            .unwrap()
            .code,
        "invalid_arguments"
    );
}

#[tokio::test]
async fn host_codes_pass_through_and_a_lost_claim_gets_the_reviewed_copy() {
    for code in ["not_found", "busy", "invalid_arguments", "timeout"] {
        let reads = reads_with(Err(ServiceError::new(code, "host copy", false)));
        let error = source(&*reads, &Start::Retry("gen_a".into()), deadline())
            .await
            .err()
            .unwrap();
        assert_eq!(
            (error.code.as_str(), error.message.as_str()),
            (code, "host copy")
        );
    }
    let reads = reads_with(Err(ServiceError::new("conflict", "other copy", false)));
    let error = source(&*reads, &Start::Retry("gen_a".into()), deadline())
        .await
        .err()
        .unwrap();
    assert_eq!(error.code, "conflict");
    assert_eq!(error.message, "This image was already retried.");
}

#[tokio::test]
async fn a_record_without_a_model_or_with_a_mismatched_total_cannot_be_retried() {
    let mut no_model = recorded(json!("m:default"), json!({}));
    no_model["request"].as_object_mut().unwrap().remove("model");
    let mut wrong_total = recorded(json!("m:default"), json!({}));
    wrong_total["total"] = json!(3);
    for reply in [no_model, wrong_total, json!({"total":1})] {
        let reads = reads_with(Ok(reply));
        assert!(source(&*reads, &Start::Retry("gen_a".into()), deadline())
            .await
            .is_err());
    }
}
