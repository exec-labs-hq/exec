use std::sync::Arc;

use exec_domain::auth_session::AuthSessionPort;
use serde_json::{json, Value};

use super::{context, seeded, Seeded};
use crate::capabilities::SessionControl;
use crate::dispatch::RequestContext;
use crate::wire::WireShellEffect;

struct NoEffects;

impl SessionControl for NoEffects {
    fn request_credential(&self, _: String, _: u64, _: i64) -> bool {
        false
    }

    fn request_shell_effect(&self, _: String, _: u64, _: WireShellEffect) -> bool {
        false
    }
}

fn native() -> Seeded {
    let fixture = seeded();
    let services = &fixture.daemon.services;
    services.accounts.attest_fixture(Some("user-1"));
    services.session.bind(
        "test-subscriber".into(),
        Some(context("user-1").principal),
        73,
        Arc::new(NoEffects),
    );
    fixture
}

fn authorize(fixture: &Seeded, ctx: &RequestContext, payload: Value) -> Result<Value, String> {
    crate::dispatch::dispatch_unary(
        &fixture.daemon.services,
        ctx,
        "authorize_studio_worktree",
        payload,
    )
    .map_err(|error| error.code.to_owned())
}

fn grant(fixture: &Seeded) -> Result<Value, String> {
    authorize(
        fixture,
        &context("user-1"),
        json!({"thread_id": "thread-1"}),
    )
}

fn execute(fixture: &Seeded, sql: &str) {
    fixture
        .daemon
        .services
        .store
        .lock_connection()
        .unwrap()
        .execute_batch(sql)
        .unwrap();
}

#[test]
fn studio_grants_the_canonical_owned_directory_and_persisted_epoch() {
    let fixture = native();
    let result = grant(&fixture).unwrap();
    let path = fixture
        ._guard
        .path()
        .canonicalize()
        .unwrap()
        .join("worktree");
    assert_eq!(result["worktree_path"], json!(path));
    assert_eq!(result["roots"], json!([path]));
    assert_eq!(result["account_epoch"], 1);
    assert_ne!(
        result["account_epoch"], 73,
        "native transition counters are unrelated"
    );
    assert_eq!(result.as_object().unwrap().len(), 3);
}

#[test]
fn studio_rejects_unknown_fields_and_caller_supplied_authority() {
    let fixture = native();
    for payload in [
        json!({}),
        json!({"thread_id": ""}),
        json!({"thread_id": " "}),
        json!({"thread_id": "x".repeat(129)}),
        json!({"thread_id": 1}),
        json!({"thread_id": "thread-1", "worktree_path": "/etc"}),
        json!({"thread_id": "thread-1", "user_id": "user-1"}),
        json!({"thread_id": "thread-1", "account_epoch": 1}),
        json!({"thread_id": "thread-1", "roots": ["/"]}),
    ] {
        assert_eq!(
            authorize(&fixture, &context("user-1"), payload),
            Err("invalid_request".into())
        );
    }
}

#[test]
fn studio_rejects_remote_file_and_stale_connections_even_with_the_same_principal() {
    let fixture = native();
    for subscriber_id in [
        "remote-bearer-lease",
        "file-connection",
        "old-native-connection",
    ] {
        let mut ctx = context("user-1");
        ctx.subscriber_id = subscriber_id.into();
        assert_eq!(
            authorize(&fixture, &ctx, json!({"thread_id": "thread-1"})),
            Err("signed_out".into())
        );
    }
    fixture.daemon.services.session.unbind("test-subscriber");
    assert_eq!(grant(&fixture), Err("signed_out".into()));
}

#[test]
fn studio_rejects_delegated_calls_even_on_a_matching_native_connection() {
    let fixture = native();
    let services = &fixture.daemon.services;
    let mut ctx = context("user-1");
    let environment = services
        .delegations
        .issue_root(
            ctx.principal.clone(),
            "thread-1".into(),
            "conversation-1".into(),
        )
        .unwrap();
    ctx.delegated_actor = services
        .delegations
        .authenticate(&environment.capability, services.now_ms());
    assert!(ctx.delegated_actor.is_some());
    assert_eq!(
        authorize(&fixture, &ctx, json!({"thread_id": "thread-1"})),
        Err("signed_out".into())
    );
}

#[test]
fn studio_rechecks_the_full_native_principal_and_persisted_account() {
    let fixture = native();
    let mut ctx = context("user-1");
    ctx.principal.organization_id = Some("foreign-org".into());
    assert_eq!(
        authorize(&fixture, &ctx, json!({"thread_id": "thread-1"})),
        Err("signed_out".into())
    );
    assert_eq!(
        authorize(
            &fixture,
            &context("user-2"),
            json!({"thread_id": "thread-1"})
        ),
        Err("signed_out".into())
    );
    fixture
        .daemon
        .services
        .accounts
        .observe_session(Some("user-2"))
        .unwrap();
    assert_eq!(grant(&fixture), Err("signed_out".into()));
}

#[test]
fn studio_reads_a_fresh_persisted_epoch_after_same_user_sign_in() {
    let fixture = native();
    let first = grant(&fixture).unwrap()["account_epoch"].as_u64().unwrap();
    let accounts = &fixture.daemon.services.accounts;
    accounts.observe_session(None).unwrap();
    assert_eq!(grant(&fixture), Err("signed_out".into()));
    accounts.observe_session(Some("user-1")).unwrap();
    let next = grant(&fixture).unwrap()["account_epoch"].as_u64().unwrap();
    assert!(next > first);
    assert_eq!(next, accounts.require("user-1").unwrap().epoch);
}

#[test]
fn studio_requires_an_active_owned_repository_and_thread() {
    let fixture = native();
    for (change, restore) in [
        (
            "UPDATE threads SET state='archived'",
            "UPDATE threads SET state='active'",
        ),
        (
            "UPDATE threads SET deleted_at=1",
            "UPDATE threads SET deleted_at=NULL",
        ),
        (
            "UPDATE threads SET kind='task',repository_id=NULL,branch=''",
            "UPDATE threads SET kind='repository',repository_id='repo-1',branch='main'",
        ),
        (
            "UPDATE threads SET user_id='user-2'",
            "UPDATE threads SET user_id='user-1'",
        ),
        (
            "UPDATE repositories SET user_id='user-2'",
            "UPDATE repositories SET user_id='user-1'",
        ),
        (
            "UPDATE repositories SET deleted_at=1",
            "UPDATE repositories SET deleted_at=NULL",
        ),
    ] {
        execute(&fixture, change);
        assert_eq!(
            grant(&fixture),
            Err("workspace_unavailable".into()),
            "{change}"
        );
        execute(&fixture, restore);
        assert!(grant(&fixture).is_ok(), "{restore}");
    }
    assert_eq!(
        authorize(
            &fixture,
            &context("user-1"),
            json!({"thread_id": "missing"})
        ),
        Err("workspace_unavailable".into())
    );
}

#[test]
fn studio_refuses_missing_worktrees_and_files() {
    let fixture = native();
    let root = fixture._guard.path().join("worktree");
    std::fs::remove_dir_all(&root).unwrap();
    assert_eq!(grant(&fixture), Err("workspace_unavailable".into()));
    std::fs::write(root, "not a directory").unwrap();
    assert_eq!(grant(&fixture), Err("workspace_unavailable".into()));
}
