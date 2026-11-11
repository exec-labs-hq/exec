//! Exercises actual retained calls and daemon dispatch with bounded synthetic sessions.
use std::sync::Arc;

use exec_mcp_hub::Principal;
use serde_json::json;

#[path = "app_studio_canvas_effect_tests.rs"]
mod canvas_effect_tests;
#[path = "app_studio_isolated_tests.rs"]
mod isolated_tests;
#[path = "app_studio_personal_tests.rs"]
mod personal_tests;
#[path = "app_studio_scope_tests.rs"]
mod scope_tests;
#[path = "app_studio_test_support.rs"]
mod support;
use support::{catalog, lab, lab_with, open_create, Hello, Hold, NATIVE};

#[test]
fn the_authorization_fixture_starts_no_perpetual_worker_engine() {
    let lab = lab();
    assert!(
        lab.daemon.loop_engine.is_none(),
        "authorization fixtures must not start background workers against disposable state"
    );
}

#[test]
fn a_retained_managed_call_carries_its_verified_principal_and_authorizes_its_owned_worktree() {
    let lab = lab();
    let held = open_create(&lab, "call-1");
    assert_eq!(
        lab.daemon
            .services
            .app_tools
            .trusted_call(NATIVE, "call-1")
            .unwrap()
            .principal,
        lab.principal
    );
    let value = lab
        .authorize(
            NATIVE,
            json!({"call_id": "call-1", "worktree": lab.worktree}),
        )
        .unwrap();
    assert_eq!(value["thread_id"], "thread-1");
    assert_eq!(value["worktree_path"], json!(lab.worktree));
    assert_eq!(value["roots"], json!([lab.worktree]));
    assert_eq!(value["account_epoch"], 1);
    assert_eq!(
        value["actor"],
        json!(format!("agent:mcp:{}", lab.session_id()))
    );
    assert!(value.get("run_id").is_none() && value.get("expires_at_ms").is_none());
    drop(held);
}

#[test]
fn identity_comes_from_the_retained_call_never_the_payload() {
    let lab = lab();
    let _held = open_create(&lab, "call-1");
    for extra in [
        "user_id",
        "account_epoch",
        "principal",
        "actor",
        "thread_id",
        "roots",
        "session",
        "context",
        "worktree_path",
    ] {
        let mut payload = json!({"call_id": "call-1", "worktree": lab.worktree});
        payload[extra] = json!("forged");
        assert!(lab.authorize(NATIVE, payload).is_err(), "{extra}");
    }
    assert_eq!(
        lab.authorize(
            NATIVE,
            json!({"call_id": "unknown", "worktree": lab.worktree})
        ),
        Err("not_allowed".into())
    );
}

#[test]
fn requested_targets_must_equal_the_retained_originals_and_a_local_user_cannot_name_a_run() {
    let lab = lab();
    let _read = lab.hold(
        "read",
        "canvas_read",
        Principal::LocalUser,
        json!({"canvas": "cp_test"}),
    );
    let _write = lab.hold(
        "write",
        "canvas_render_jsx",
        Principal::LocalUser,
        json!({"canvas": "cp_test", "jsx": "<Frame/>", "run_id": "run-x"}),
    );
    let base = |call: &str| json!({"call_id": call, "canvas": "cp_test", "worktree": lab.worktree});
    let mut other = base("read");
    other["canvas"] = json!("cp_other");
    assert_eq!(lab.authorize(NATIVE, other), Err("not_allowed".into()));
    let mut invented = base("read");
    invented["run_id"] = json!("run-x");
    assert_eq!(lab.authorize(NATIVE, invented), Err("not_allowed".into()));
    let mut named = base("write");
    named["run_id"] = json!("run-x");
    assert_eq!(
        lab.authorize(NATIVE, named),
        Err("not_allowed".into()),
        "unscoped LocalUser may not claim a run"
    );
    assert!(
        lab.daemon
            .services
            .app_tools
            .trusted_call(NATIVE, "read")
            .is_some(),
        "refusal does not consume the call"
    );
}

#[test]
fn the_worktree_must_be_an_owned_canonical_path_and_create_uses_only_its_explicit_target() {
    let lab = lab();
    let _held = open_create(&lab, "call-1");
    assert_eq!(
        lab.authorize(
            NATIVE,
            json!({"call_id": "call-1", "worktree": lab.foreign})
        ),
        Err("not_allowed".into()),
        "create targets exactly the retained worktree"
    );
    let _hello = lab.hold(
        "hello",
        "canvas_open",
        lab.principal.clone(),
        json!({"create": {"title": "T"}}),
    );
    assert!(
        lab.authorize(
            NATIVE,
            json!({"call_id": "hello", "worktree": lab.worktree})
        )
        .is_ok(),
        "authoritative managed workspace"
    );
    // Production order: a hello-workspace open must name EXACTLY the announced workspace; a different path or an
    // omitted one is refused as not_allowed before any ownership lookup.
    assert_eq!(
        lab.authorize(NATIVE, json!({"call_id": "hello", "worktree": lab.foreign})),
        Err("not_allowed".into())
    );
    assert_eq!(
        lab.authorize(NATIVE, json!({"call_id": "hello"})),
        Err("not_allowed".into()),
        "omitting the announced workspace is not a way to discover another"
    );
    let _read = lab.hold(
        "read",
        "canvas_read",
        lab.principal.clone(),
        json!({"canvas": "cp_test"}),
    );
    assert_eq!(
        lab.authorize(
            NATIVE,
            json!({"call_id": "read", "canvas": "cp_test", "worktree": lab.foreign})
        ),
        Err("workspace_unavailable".into()),
        "another account's registered checkout is not owned"
    );
}

#[test]
fn untrusted_hello_hints_cannot_rebind_a_managed_calls_owned_checkout() {
    for hello in [Hello::Foreign, Hello::Absent] {
        let lab = lab_with(hello);
        let _held = lab.hold(
            "hello",
            "canvas_open",
            lab.principal.clone(),
            json!({"create": {"title": "T"}}),
        );
        assert!(lab
            .authorize(
                NATIVE,
                json!({"call_id": "hello", "worktree": lab.worktree})
            )
            .is_ok());
        assert_eq!(
            lab.authorize(NATIVE, json!({"call_id": "hello", "worktree": lab.foreign})),
            Err("not_allowed".into())
        );
        assert_eq!(
            lab.authorize(NATIVE, json!({"call_id": "hello"})),
            Err("not_allowed".into())
        );
    }
}

#[test]
fn an_unpaired_local_caller_cannot_authorize_a_native_canvas_effect() {
    let lab = lab();
    let _held = lab.hold(
        "unpaired",
        "canvas_read",
        Principal::LocalUser,
        json!({"canvas":"cp_test"}),
    );
    assert_eq!(
        lab.authorize(
            NATIVE,
            json!({"call_id":"unpaired", "canvas":"cp_test", "worktree":lab.worktree})
        ),
        Err("not_allowed".into())
    );
}

#[test]
fn only_the_exact_current_native_connection_may_ask() {
    let lab = lab();
    let _held = open_create(&lab, "call-1");
    let payload = json!({"call_id": "call-1", "worktree": lab.worktree});
    assert!(
        lab.authorize("other-subscriber", payload.clone()).is_err(),
        "unbound/remote subscriber"
    );
    lab.daemon
        .services
        .app_tools
        .attach("replacement", Arc::new(Hold::default()), catalog(), None);
    assert!(
        lab.authorize(NATIVE, payload).is_err(),
        "a replaced connection orphans its old calls"
    );
}
