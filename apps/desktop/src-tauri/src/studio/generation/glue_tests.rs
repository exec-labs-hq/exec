#![allow(clippy::unwrap_used, clippy::expect_used)]
//! Glue (S11): the pure begin steps, the real `drive`, a real loopback "Go API" (test_server),
//! the real validate-and-atomic-media-write, and a recording fake Host, for Console and MCP,
//! with exact placement (`at`) and a retry after a failure. `begin_and_spawn` itself needs an
//! AppHandle, so `start` repeats its pure steps in the same order (source, resolve, args).
use std::time::{Duration, Instant};

use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};

use super::begin::confirm_for_tests;
use super::drive_support::{fences, Log};
use super::effects::Effects;
use super::glue_support::{png_reply, Glue};
use super::reads::{resolve, source};
use super::request::{begin_args, host_request, Start};
use super::retry_tests::{deadline, FakeReads};
use super::runner::{drive, Plan};

/// The pure steps of `begin_and_spawn` in order, then the Host `generation.begin`.
async fn start(
    glue: &Glue,
    reads: &FakeReads,
    start: Start,
    id: &str,
    actor: &str,
    identity: Value,
) -> Plan {
    let parsed = source(reads, &start, deadline()).await.unwrap();
    let resolved = resolve(reads, &parsed, deadline()).await.unwrap();
    let host = match &start {
        Start::Fresh(request) => Some(host_request(request, &parsed, &resolved)),
        Start::Retry(_) => None,
    };
    let begin = begin_args(
        id,
        parsed.retry_of.as_deref(),
        host,
        actor.into(),
        &identity,
    );
    let refs = parsed.wire.refs.as_ref().map_or(0, Vec::len);
    let reply = glue
        .host("generation.begin", begin, deadline())
        .await
        .unwrap();
    let (_, held) = confirm_for_tests(&reply, usize::from(parsed.count), refs).unwrap();
    Plan {
        count: usize::from(parsed.count),
        prompt: parsed.wire.prompt,
        model: resolved.model,
        params: resolved.params,
        refs: held,
    }
}

async fn run(glue: &Glue, id: &str, plan: &Plan) -> Result<(), ServiceError> {
    let log: Log = Default::default();
    let mut cost = None;
    let deadline = crate::studio::deadline::Deadline(Instant::now() + Duration::from_secs(60));
    let result = drive(&fences(&log, None), glue, id, deadline, plan, &mut cost).await;
    if let Err(error) = &result {
        let args = json!({"generationId":id,"code":error.code,"message":error.message});
        glue.fail(args, deadline).await.unwrap();
    }
    result
}

async fn fresh_with_at(actor: &str, identity: Value) {
    let glue = Glue::new(vec![(200, png_reply(2))]);
    let reads = FakeReads::default();
    let request = json!({"prompt":"a red fox","count":2,"at":{"x":120,"y":-40.5}});
    let plan = start(
        &glue,
        &reads,
        Start::Fresh(request),
        "gen_one",
        actor,
        identity.clone(),
    )
    .await;
    run(&glue, "gen_one", &plan).await.unwrap();
    assert_eq!(*reads.calls.lock().unwrap(), ["catalog", "saved"]);
    let begin = &glue.call("generation.begin")[0];
    assert_eq!(begin["request"]["at"], json!({"x":120,"y":-40.5}));
    assert_eq!(
        begin["request"]["model"], "m:other",
        "the saved model wins over the default"
    );
    assert_eq!(begin["actor"], actor);
    for (key, value) in identity.as_object().unwrap() {
        assert_eq!(&begin[key], value);
    }
    assert_eq!(
        glue.ops(),
        [
            "generation.begin",
            "generation.progress",
            "media.register",
            "generation.progress",
            "media.register",
            "generation.progress",
            "generation.complete"
        ]
    );
    let sent = glue.server.requests();
    assert_eq!(sent.len(), 1, "exactly one purchase");
    assert!(sent[0]
        .headers
        .to_lowercase()
        .contains("idempotency-key: gen_one"));
    let body: Value = serde_json::from_slice(&sent[0].body).unwrap();
    assert_eq!(
        (body["model"].as_str(), body["n"].as_u64()),
        (Some("m:other"), Some(2))
    );
    let complete = &glue.call("generation.complete")[0];
    assert_eq!(complete["costUsd"], "0.04");
    for output in complete["outputs"].as_array().unwrap() {
        let hash = output["hash"].as_str().unwrap();
        let file = glue
            .project
            .directory
            .join("media")
            .join(&hash[..2])
            .join(format!("{hash}.png"));
        assert!(file.is_file(), "stored by hash in the project media");
    }
    assert_eq!(glue.call("media.register")[0]["source"], "generated");
}

#[tokio::test]
async fn console_begin_catalog_post_media_register_complete_with_exact_placement() {
    fresh_with_at("person:me", json!({"clientId":"client-1"})).await;
}

#[tokio::test]
async fn mcp_begin_catalog_post_media_register_complete_with_exact_placement() {
    fresh_with_at("agent:run-1", json!({"runId":"run-1"})).await;
}

#[tokio::test]
async fn a_paid_partial_batch_installs_its_image_and_declares_partial_completion_once() {
    let mut response: Value = serde_json::from_slice(&png_reply(1)).unwrap();
    response["status"] = json!("partial");
    response["requested"] = json!(2);
    response["failure_code"] = json!("timeout");
    response["cost_usd"] = json!("");
    let glue = Glue::new(vec![(200, serde_json::to_vec(&response).unwrap())]);
    let plan = start(
        &glue,
        &FakeReads::default(),
        Start::Fresh(json!({"prompt":"a red fox","count":2})),
        "gen_partial",
        "person:me",
        json!({"clientId":"c1"}),
    )
    .await;
    run(&glue, "gen_partial", &plan).await.unwrap();
    assert_eq!(glue.server.requests().len(), 1);
    assert_eq!(glue.call("media.register").len(), 1);
    let complete = &glue.call("generation.complete")[0];
    assert_eq!(complete["partial"], true);
    assert_eq!(complete["outputs"].as_array().unwrap().len(), 1);
    assert!(
        complete.get("costUsd").is_none(),
        "an uncertain sibling charge stays unknown"
    );
    assert!(glue.call("generation.fail").is_empty());
}

#[tokio::test]
async fn a_retry_after_a_provider_failure_is_a_new_purchase_on_the_same_placeholders() {
    let refusal = br#"{"error":{"code":"provider_rejected","message":"vendor says no: sk-1","retryable":false}}"#;
    let glue = Glue::new(vec![(422, refusal.to_vec()), (200, png_reply(1))]);
    let reads = FakeReads::default();
    let request = json!({"prompt":"a red fox","model":"m:default","at":{"x":5,"y":6}});
    let plan = start(
        &glue,
        &reads,
        Start::Fresh(request),
        "gen_a",
        "person:me",
        json!({"clientId":"c1"}),
    )
    .await;
    let error = run(&glue, "gen_a", &plan).await.unwrap_err();
    assert_eq!(error.code, "provider_rejected");
    let failed = &glue.call("generation.fail")[0];
    assert_eq!(failed["code"], "provider_rejected");
    assert!(!failed["message"].as_str().unwrap().contains("vendor"));
    assert!(glue.call("generation.complete").is_empty());

    let recorded = json!({"request":{"prompt":"a red fox","count":1,"model":"m:default",
        "params":{"resolution":"2K"},"refs":[],"mode":"create","at":{"x":5,"y":6}},"total":1});
    *reads.source.lock().unwrap() = Some(Ok(recorded));
    let identity = json!({"clientId":"c2"});
    let plan = start(
        &glue,
        &reads,
        Start::Retry("gen_a".into()),
        "gen_b",
        "person:me",
        identity,
    )
    .await;
    run(&glue, "gen_b", &plan).await.unwrap();
    let begins = glue.call("generation.begin");
    assert_eq!(
        begins[1],
        json!({"generationId":"gen_b","retryOf":"gen_a","actor":"person:me","clientId":"c2"})
    );
    let sent = glue.server.requests();
    assert_eq!(sent.len(), 2, "one POST per generation, none repeated");
    assert!(sent[0]
        .headers
        .to_lowercase()
        .contains("idempotency-key: gen_a"));
    assert!(sent[1]
        .headers
        .to_lowercase()
        .contains("idempotency-key: gen_b"));
    let (first, second): (Value, Value) = (
        serde_json::from_slice(&sent[0].body).unwrap(),
        serde_json::from_slice(&sent[1].body).unwrap(),
    );
    assert_eq!(
        (&first["model"], &first["prompt"]),
        (&second["model"], &second["prompt"])
    );
    assert_eq!(glue.call("generation.complete").len(), 1);
}
