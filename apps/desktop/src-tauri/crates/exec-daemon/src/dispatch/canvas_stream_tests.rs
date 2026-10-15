//! Specification tests for the native-only Canvas stream dispatch (contracts 12.4.2). New port: these are
//! not fail-before-fix proofs. A real booted daemon fixture, a real native session binding, no stand-ins.
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Instant;

use exec_domain::VerifiedPrincipal;
use serde_json::{json, Value};

use super::{dispatch_canvas_stream, supports};
use crate::capabilities::SessionControl;
use crate::dispatch::{RequestContext, RequestControl};
use crate::wire::WireShellEffect;

const NATIVE: &str = "test-subscriber";

struct NoEffects;
impl SessionControl for NoEffects {
    fn request_credential(&self, _: String, _: u64, _: i64) -> bool {
        false
    }
    fn request_shell_effect(&self, _: String, _: u64, _: WireShellEffect) -> bool {
        false
    }
}

fn principal() -> VerifiedPrincipal {
    VerifiedPrincipal {
        user_id: "user-1".into(),
        organization_id: None,
        organization_role: None,
    }
}

fn context(subscriber: &str, control: bool) -> RequestContext {
    RequestContext {
        principal: principal(),
        subscriber_id: subscriber.into(),
        delegated_actor: None,
        control: control.then(|| RequestControl {
            cancelled: Arc::new(AtomicBool::new(false)),
            received_at: Instant::now(),
        }),
    }
}

struct Lab {
    daemon: crate::boot::Daemon,
    _root: tempfile::TempDir,
}

fn lab() -> Lab {
    let root = tempfile::Builder::new()
        .prefix("canvas-stream-")
        .tempdir_in("/tmp")
        .unwrap();
    let daemon = crate::boot::boot_test_fixture(root.path()).unwrap();
    daemon.services.accounts.attest_fixture(Some("user-1"));
    daemon
        .services
        .session
        .bind(NATIVE.into(), Some(principal()), 73, Arc::new(NoEffects));
    Lab {
        daemon,
        _root: root,
    }
}

fn run(
    lab: &Lab,
    subscriber: &str,
    control: bool,
    name: &str,
    payload: Value,
) -> Result<Value, String> {
    dispatch_canvas_stream(
        &lab.daemon.services,
        &context(subscriber, control),
        name,
        payload,
    )
    .map_err(|error| error.code)
}

fn create(extra: Value) -> Value {
    let mut base = json!({"thread_id":"thread-1","project_id":"cp_test","run_id":"run-1","account_epoch":1,
        "harness_id":"codex","model_id":null,"budget_ms":42000});
    for (key, value) in extra.as_object().cloned().unwrap_or_default() {
        base[key] = value;
    }
    base
}

fn identity() -> Value {
    json!({"thread_id":"thread-1","project_id":"cp_test","run_id":"run-1","account_epoch":1,"session_id":"s1"})
}

#[test]
fn exactly_the_four_native_names_are_served_and_none_is_a_generic_harness_stream() {
    for name in [
        "studio_canvas_harness_create",
        "studio_canvas_harness_send",
        "studio_canvas_harness_respond",
        "studio_canvas_harness_close",
    ] {
        assert!(supports(name), "{name}");
        assert!(
            !crate::dispatch::harness_stream::supports(name),
            "{name} must not be a generic harness stream"
        );
    }
    assert!(!supports("harness_session_create") && !supports("document_harness_session_create"));
}

#[test]
fn every_operation_needs_the_exact_native_connection() {
    let lab = lab();
    for (name, payload) in [
        ("studio_canvas_harness_create", create(json!({}))),
        ("studio_canvas_harness_send", {
            let mut v = identity();
            v["text"] = json!("hi");
            v["effort"] = Value::Null;
            v
        }),
        ("studio_canvas_harness_close", identity()),
    ] {
        assert_eq!(
            run(&lab, "unbound-connection", true, name, payload).unwrap_err(),
            "signed_out",
            "{name}"
        );
    }
}

#[test]
fn the_dtos_deny_unknown_keys_so_no_renderer_style_field_is_accepted() {
    let lab = lab();
    for extra in [
        json!({"worktree_path":"/tmp"}),
        json!({"user_id":"user-2"}),
        json!({"actor":"person:x"}),
        json!({"session_id":"s"}),
        json!({"mcp_token":"secret"}),
    ] {
        assert_eq!(
            run(
                &lab,
                NATIVE,
                true,
                "studio_canvas_harness_create",
                create(extra.clone())
            )
            .unwrap_err(),
            "invalid_request",
            "{extra}"
        );
    }
    let mut send = identity();
    send["text"] = json!("hi");
    send["effort"] = Value::Null;
    send["mcp_token"] = json!("secret");
    assert_eq!(
        run(&lab, NATIVE, true, "studio_canvas_harness_send", send).unwrap_err(),
        "invalid_request"
    );
}

#[test]
fn create_validates_bounds_before_any_authority_read() {
    let lab = lab();
    for bad in [
        json!({"budget_ms":0}),
        json!({"budget_ms":42001}),
        json!({"account_epoch":0}),
        json!({"account_epoch":9_007_199_254_740_992_u64}),
        json!({"harness_id":""}),
        json!({"harness_id":"h".repeat(129)}),
        json!({"model_id":""}),
        json!({"thread_id":"  "}),
        json!({"run_id":"r".repeat(513)}),
    ] {
        assert_eq!(
            run(
                &lab,
                NATIVE,
                true,
                "studio_canvas_harness_create",
                create(bad.clone())
            )
            .unwrap_err(),
            "invalid_request",
            "{bad}"
        );
    }
}

#[test]
fn create_and_send_need_the_current_lease_epoch_but_close_does_not_compare_it() {
    let lab = lab();
    assert_eq!(
        run(
            &lab,
            NATIVE,
            true,
            "studio_canvas_harness_create",
            create(json!({"account_epoch":2}))
        )
        .unwrap_err(),
        "signed_out"
    );
    let mut send = identity();
    send["account_epoch"] = json!(2);
    send["text"] = json!("hi");
    send["effort"] = Value::Null;
    assert_eq!(
        run(&lab, NATIVE, true, "studio_canvas_harness_send", send).unwrap_err(),
        "signed_out"
    );
    let mut close = identity();
    close["account_epoch"] = json!(2);
    assert_eq!(
        run(&lab, NATIVE, true, "studio_canvas_harness_close", close).unwrap_err(),
        "scoped_session_unavailable",
        "the lease epoch is not compared: the domain matches the captured epoch and finds no slot"
    );
}

#[test]
fn create_without_the_transport_control_is_a_refusal_never_a_default() {
    let lab = lab();
    assert_eq!(
        run(
            &lab,
            NATIVE,
            false,
            "studio_canvas_harness_create",
            create(json!({}))
        )
        .unwrap_err(),
        "internal"
    );
}

#[test]
fn pi_and_unknown_agents_are_refused_before_any_store_read_or_slot() {
    let lab = lab();
    for harness in ["pi", "not_a_harness"] {
        let refused = run(
            &lab,
            NATIVE,
            true,
            "studio_canvas_harness_create",
            create(json!({"harness_id":harness})),
        );
        assert_eq!(refused.unwrap_err(), "unsupported_capability", "{harness}");
    }
}
