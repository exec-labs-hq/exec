//! Scope, revocation and discovery cases for the Canvas authorization tests (a child of `studio_tests`).
use exec_mcp_hub::{CanvasScope, ConversationScope, OrchestrationAccess, Principal};
use serde_json::json;

use super::support::{lab, open_create, NATIVE};

#[test]
fn an_ended_hub_session_or_a_changed_account_revokes_a_still_pending_call() {
    let mut lab = lab();
    let _a = open_create(&lab, "a");
    let _b = open_create(&lab, "b");
    lab.daemon.services.accounts.attest_fixture(Some("user-2"));
    assert_eq!(
        lab.authorize(NATIVE, json!({"call_id": "a", "worktree": lab.worktree})),
        Err("signed_out".into())
    );
    lab.daemon.services.accounts.attest_fixture(Some("user-1"));
    drop(lab.session.take()); // real hub teardown removes the admitted metadata before provider callbacks
    assert_eq!(
        lab.authorize(NATIVE, json!({"call_id": "b", "worktree": lab.worktree})),
        Err("not_allowed".into())
    );
}

#[test]
fn a_forged_scoped_principal_without_a_live_capability_is_refused() {
    let lab = lab();
    let canvas = Principal::Canvas(CanvasScope {
        user_id: "user-1".into(),
        account_epoch: 1,
        thread_id: "thread-1".into(),
        project_id: "cp_test".into(),
        run_id: "run-1".into(),
        harness_session_id: "hs-1".into(),
        capability_id: "synthetic".into(),
    });
    let conversation = Principal::Conversation(ConversationScope {
        user_id: "user-1".into(),
        thread_id: "thread-1".into(),
        conversation_id: "conv-1".into(),
        run_id: None,
        orchestration: OrchestrationAccess::None,
        capability_id: "synthetic".into(),
    });
    let _c = lab.hold(
        "canvas",
        "canvas_read",
        canvas,
        json!({"canvas": "cp_test"}),
    );
    let _v = lab.hold(
        "conv",
        "canvas_read",
        conversation,
        json!({"canvas": "cp_test"}),
    );
    for call in ["canvas", "conv"] {
        let payload = json!({"call_id": call, "canvas": "cp_test", "worktree": lab.worktree});
        assert_eq!(
            lab.authorize(NATIVE, payload),
            Err("not_allowed".into()),
            "{call}: no grant/capability is live"
        );
    }
}

#[test]
fn worktree_discovery_lists_only_owned_checkouts_and_refuses_untargeted_or_unknown_calls() {
    let lab = lab();
    let _list = lab.hold("list", "canvas_list", lab.principal.clone(), json!({}));
    let value = lab.worktrees("list").unwrap();
    assert_eq!(
        value["worktrees"],
        json!([{"thread_id": "thread-1", "worktree_path": lab.worktree, "roots": [lab.worktree]}])
    );
    assert_eq!(value["account_epoch"], 1);
    let _models = lab.hold("models", "canvas_models", lab.principal.clone(), json!({}));
    let _tools = lab.hold("tools", "canvas_tools", lab.principal.clone(), json!({}));
    let _schema = lab.hold(
        "schema",
        "canvas_tool_schema",
        lab.principal.clone(),
        json!({"name": "set_blend"}),
    );
    let _browser = lab.hold("browser", "browser_read", lab.principal.clone(), json!({}));
    assert_eq!(lab.worktrees("models").unwrap()["worktrees"], json!([]));
    assert_eq!(lab.worktrees("tools").unwrap()["worktrees"], json!([]));
    assert_eq!(lab.worktrees("schema").unwrap()["worktrees"], json!([]));
    assert!(
        lab.worktrees("browser").is_err(),
        "ordinary tools never use either operation"
    );
    assert!(lab.worktrees("missing").is_err());
}

#[test]
fn retained_call_gate_admits_canvas_media_probe_and_canvas_media_frame() {
    let lab = lab();
    let _probe = lab.hold(
        "probe-call",
        "canvas_media_probe",
        lab.principal.clone(),
        json!({"canvas": "cp_test", "node": "1:2"}),
    );
    let _frame = lab.hold(
        "frame-call",
        "canvas_media_frame",
        lab.principal.clone(),
        json!({"canvas": "cp_test", "node": "1:2", "at": "first"}),
    );
    for call_id in ["probe-call", "frame-call"] {
        let out = lab
            .authorize(
                NATIVE,
                json!({"call_id": call_id, "canvas": "cp_test", "worktree": lab.worktree}),
            )
            .expect("retained media tool call must be admitted");
        assert_eq!(out["thread_id"], "thread-1");
    }
}

#[test]
fn retained_call_gate_admits_timeline_tools_and_refuses_wrong_project_or_foreign_worktree() {
    let lab = lab();
    let _read = lab.hold(
        "tl-read",
        "canvas_timeline_read",
        lab.principal.clone(),
        json!({"canvas": "cp_test"}),
    );
    let _edit = lab.hold(
        "tl-edit",
        "canvas_timeline_edit",
        lab.principal.clone(),
        json!({"canvas": "cp_test", "ops": [{"op": "track_add", "kind": "video"}]}),
    );
    let _motion = lab.hold(
        "tl-motion",
        "canvas_motion_write",
        lab.principal.clone(),
        json!({"canvas": "cp_test", "html": "<template></template>", "place": {"start": 0, "dur": 60}}),
    );
    let _blocks = lab.hold(
        "tl-blocks",
        "canvas_motion_blocks",
        lab.principal.clone(),
        json!({"canvas": "cp_test"}),
    );
    let _motion_check = lab.hold(
        "tl-motion-check",
        "canvas_motion_check",
        lab.principal.clone(),
        json!({"canvas": "cp_test", "clip": "c_mot1"}),
    );
    for call_id in [
        "tl-read",
        "tl-edit",
        "tl-motion",
        "tl-blocks",
        "tl-motion-check",
    ] {
        let out = lab
            .authorize(
                NATIVE,
                json!({"call_id": call_id, "canvas": "cp_test", "worktree": lab.worktree}),
            )
            .expect("retained timeline tool call must be admitted");
        assert_eq!(out["thread_id"], "thread-1");
        assert!(
            lab.authorize(
                NATIVE,
                json!({"call_id": call_id, "canvas": "cp_other", "worktree": lab.worktree}),
            )
            .is_err(),
            "wrong project id must be refused"
        );
        assert!(
            lab.authorize(
                NATIVE,
                json!({"call_id": call_id, "canvas": "cp_test", "worktree": lab.foreign}),
            )
            .is_err(),
            "foreign worktree must be refused"
        );
    }
}

#[test]
fn worktree_discovery_checks_retained_canvas_list_arguments() {
    let lab = lab();
    for args in [
        json!({}),
        json!({"include_drafts": false}),
        json!({"include_drafts": true, "cursor": "cp_a", "limit": 50}),
    ] {
        let _list = lab.hold("valid", "canvas_list", lab.principal.clone(), args.clone());
        assert_eq!(
            lab.worktrees("valid").unwrap()["worktrees"][0]["worktree_path"],
            json!(lab.worktree),
            "{args}"
        );
    }
    for args in [
        json!({"x": 1}),
        json!({"canvas": "cp_a"}),
        json!({"include_drafts": true, "x": 1}),
        json!({"include_drafts": "true"}),
        json!({"include_drafts": null}),
        json!({"cursor": "cp_a"}),
        json!({"include_drafts": false, "limit": 1}),
        json!({"include_drafts": true, "cursor": "invalid"}),
        json!({"include_drafts": true, "cursor": null}),
        json!({"include_drafts": true, "limit": 0}),
        json!({"include_drafts": true, "limit": 51}),
        json!({"include_drafts": true, "limit": null}),
    ] {
        let _list = lab.hold(
            "invalid",
            "canvas_list",
            lab.principal.clone(),
            args.clone(),
        );
        assert_eq!(
            lab.worktrees("invalid"),
            Err("not_allowed".into()),
            "{args}"
        );
    }
}
