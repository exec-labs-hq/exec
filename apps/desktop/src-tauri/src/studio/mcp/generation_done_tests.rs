#![allow(clippy::unwrap_used, clippy::expect_used)]
//! S11 done check: the exact Host `generation.begin` that `canvas_generate_image` produces for
//! the four placement situations. Native forwards the agent's target, group and references and
//! never invents a placement; the Host owns the placement itself, proven by
//! packages/studio/packages/host/tests/generation-placement.pre-port.test.ts (V2 group in view,
//! V3 frame fill, V4 image sibling version) and generation-retry.test.ts (P1 `at`).
use serde_json::{json, Map, Value};

use super::request_from;
use crate::studio::generation::testing::{
    begin_args, deadline, host_request, resolve, source, FakeReads, Start,
};

fn args(value: Value) -> Map<String, Value> {
    value.as_object().unwrap().clone()
}

/// The `generation.begin` arguments for one tool call, via the shared begin steps.
async fn begin(call: Value) -> Value {
    let request = request_from(&args(call));
    let reads = FakeReads::default();
    let parsed = source(&reads, &Start::Fresh(request.clone()), deadline())
        .await
        .unwrap();
    let resolved = resolve(&reads, &parsed, deadline()).await.unwrap();
    let host = host_request(&request, &parsed, &resolved);
    begin_args(
        "gen_1",
        None,
        Some(host),
        "agent:run-1".into(),
        &json!({"runId":"run-1"}),
    )
}

fn expected(extra: Value, refs: Value, mode: &str, model: &str) -> Value {
    let mut request = json!({"prompt":"a lighthouse","count":1,"model":model,
        "params":{"resolution":"2K"},"refs":refs,"mode":mode});
    if model == "m:other" {
        request["params"] = json!({});
    }
    request
        .as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    json!({"generationId":"gen_1","actor":"agent:run-1","runId":"run-1","request":request})
}

#[tokio::test]
async fn a_nothing_selected_call_sends_no_placement_so_the_host_plans_a_group_in_view() {
    let call = json!({"canvas":"cp_1","run_id":"run-1","prompt":"a lighthouse"});
    assert_eq!(
        begin(call).await,
        expected(json!({}), json!([]), "create", "m:other")
    );
}

#[tokio::test]
async fn a_selected_frame_is_sent_as_the_target_to_fill() {
    let call = json!({"canvas":"cp_1","run_id":"run-1","prompt":"a lighthouse","target":"1:2"});
    assert_eq!(
        begin(call).await,
        expected(json!({"target":"1:2"}), json!([]), "create", "m:other")
    );
}

#[tokio::test]
async fn a_selected_image_is_sent_as_the_target_for_a_new_version_beside_it() {
    let call = json!({"canvas":"cp_1","run_id":"run-1","prompt":"a lighthouse","target":"1:9",
        "model":"m:default"});
    let wanted = expected(json!({"target":"1:9"}), json!([]), "create", "m:default");
    assert_eq!(begin(call).await, wanted);
}

#[tokio::test]
async fn references_are_sent_as_node_ids_in_order_with_edit_mode() {
    let call = json!({"canvas":"cp_1","run_id":"run-1","prompt":"a lighthouse","mode":"edit",
        "refs":["1:3","1:4"],"model":"m:default","near":"1:3"});
    let wanted = expected(
        json!({"near":"1:3"}),
        json!(["1:3", "1:4"]),
        "edit",
        "m:default",
    );
    assert_eq!(begin(call).await, wanted);
}
