//! Personal resource list/open/save and the exact personal branch of Studio authorization.
use exec_domain::store::ledger::NewConversationBinding;
use serde_json::{json, Value};

use super::studio::native;
use super::{context, Seeded};
use crate::dispatch::RequestContext;

const ART: &str = "art_0a1b2c3d-0000-4000-8000-000000000001";

/// A personal chat owned by `user-1`: its thread id and managed folder.
pub(super) fn personal(fixture: &Seeded) -> (String, std::path::PathBuf) {
    let services = &fixture.daemon.services;
    let thread = uuid::Uuid::new_v4().to_string();
    let created = services
        .tasks
        .create_personal_conversation(
            &services.store,
            NewConversationBinding {
                id: &uuid::Uuid::new_v4().to_string(),
                thread_id: &thread,
                user_id: "user-1",
                title: "Chat",
                title_source: "generated",
                harness_id: "codex",
                selected_model_id: None,
                adapter_version: None,
                transcript_protocol: "v2",
                now: 2,
            },
        )
        .unwrap();
    (thread, created.worktree_path.into())
}

pub(super) fn call(
    fixture: &Seeded,
    ctx: &RequestContext,
    name: &str,
    payload: Value,
) -> Result<Value, String> {
    crate::dispatch::dispatch_unary(&fixture.daemon.services, ctx, name, payload)
        .map_err(|error| error.code.to_owned())
}

fn add_artifact(folder: &std::path::Path) {
    let dir = folder.join("artifacts/plan");
    std::fs::create_dir_all(&dir).unwrap();
    let manifest = json!({"schema":1,"id":ART,"title":"Plan","slug":"plan","entry":"index.html",
        "createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z","currentVersion":1,"files":["index.html"]});
    std::fs::write(dir.join("artifact.json"), manifest.to_string()).unwrap();
}

fn archive(fixture: &Seeded, thread: &str) {
    fixture
        .daemon
        .services
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET archived_at=9 WHERE thread_id=?1",
            [thread],
        )
        .unwrap();
}

#[test]
fn studio_grants_exactly_the_owned_active_personal_folder_and_nothing_wider() {
    let fixture = native();
    let (thread, folder) = personal(&fixture);
    let granted = call(
        &fixture,
        &context("user-1"),
        "authorize_studio_worktree",
        json!({"thread_id": thread}),
    )
    .unwrap();
    assert_eq!(granted["worktree_path"], json!(folder));
    assert_eq!(granted["roots"], json!([folder]));
    // The registered roots a plain file read honors are not widened by the grant.
    std::fs::write(folder.join("note.md"), "x").unwrap();
    let refused = call(
        &fixture,
        &context("user-1"),
        "read_file",
        json!({"path": folder.join("note.md")}),
    );
    assert_eq!(refused, Err("io_failed".into()));
    archive(&fixture, &thread);
    assert_eq!(
        call(
            &fixture,
            &context("user-1"),
            "authorize_studio_worktree",
            json!({"thread_id": thread})
        ),
        Err("workspace_unavailable".into()),
        "an archived chat gets no writable grant"
    );
    let viewing = call(
        &fixture,
        &context("user-1"),
        "authorize_studio_worktree",
        json!({"thread_id": thread, "allow_read_only": true}),
    )
    .unwrap();
    assert_eq!(viewing["access"], "read_only");
    assert_eq!(viewing["roots"], json!([folder]));
}

#[test]
fn a_view_only_request_never_widens_an_active_foreign_or_project_grant() {
    let fixture = native();
    let (thread, _) = personal(&fixture);
    let ask = |ctx: &RequestContext, id: &str| {
        call(
            &fixture,
            ctx,
            "authorize_studio_worktree",
            json!({"thread_id": id, "allow_read_only": true}),
        )
    };
    let active = ask(&context("user-1"), &thread).unwrap();
    assert!(
        active.get("access").is_none(),
        "an active chat stays writable"
    );
    let project = ask(&context("user-1"), "thread-1").unwrap();
    assert!(project.get("access").is_none());
    assert_eq!(
        ask(&context("user-1"), "missing"),
        Err("workspace_unavailable".into())
    );
    fixture
        .daemon
        .services
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET archived_at=9 WHERE thread_id=?1",
            [&thread],
        )
        .unwrap();
}

#[test]
fn studio_refuses_another_accounts_chat_and_a_missing_folder() {
    let fixture = native();
    let (thread, folder) = personal(&fixture);
    fixture
        .daemon
        .services
        .accounts
        .attest_fixture(Some("user-2"));
    let mut other = context("user-2");
    other.subscriber_id = "test-subscriber".into();
    fixture.daemon.services.session.bind(
        "test-subscriber".into(),
        Some(other.principal.clone()),
        74,
        std::sync::Arc::new(NoEffects),
    );
    assert_eq!(
        call(
            &fixture,
            &other,
            "authorize_studio_worktree",
            json!({"thread_id": thread})
        ),
        Err("workspace_unavailable".into())
    );
    fixture
        .daemon
        .services
        .accounts
        .attest_fixture(Some("user-1"));
    fixture.daemon.services.session.bind(
        "test-subscriber".into(),
        Some(context("user-1").principal),
        75,
        std::sync::Arc::new(NoEffects),
    );
    std::fs::remove_dir_all(&folder).unwrap();
    assert_eq!(
        call(
            &fixture,
            &context("user-1"),
            "authorize_studio_worktree",
            json!({"thread_id": thread})
        ),
        Err("workspace_unavailable".into())
    );
}

struct NoEffects;
impl crate::capabilities::SessionControl for NoEffects {
    fn request_credential(&self, _: String, _: u64, _: i64) -> bool {
        false
    }
    fn request_shell_effect(&self, _: String, _: u64, _: crate::wire::WireShellEffect) -> bool {
        false
    }
}

#[test]
fn resource_operations_take_ids_only_and_are_owner_scoped() {
    let fixture = native();
    let (thread, folder) = personal(&fixture);
    add_artifact(&folder);
    let user = context("user-1");
    let listed = call(
        &fixture,
        &user,
        "personal_resource_list",
        json!({"thread_id": thread}),
    )
    .unwrap();
    assert_eq!(listed["resources"][0]["resourceId"], ART);
    assert_eq!(listed["access"], "edit");
    let opened = call(
        &fixture,
        &user,
        "personal_resource_open",
        json!({"thread_id": thread, "resource_id": ART}),
    )
    .unwrap();
    assert_eq!(opened["admission"]["type"], "artifact");
    assert!(!opened
        .to_string()
        .contains(&folder.to_string_lossy().to_string()));
    for payload in [
        json!({"thread_id": thread, "resource_id": ART, "path": "/etc/hosts"}),
        json!({"thread_id": thread, "resource_id": ART, "worktree_path": "/"}),
        json!({"thread_id": thread, "resource_id": ART, "claim": {"worker_id": "w", "generation": 1, "report_revision": 1, "path": "x"}}),
    ] {
        assert_eq!(
            call(&fixture, &user, "personal_resource_open", payload),
            Err("invalid_request".into())
        );
    }
    let missing = call(
        &fixture,
        &user,
        "personal_resource_open",
        json!({"thread_id": thread, "resource_id": "art_none"}),
    );
    assert_eq!(missing, Err("not_found".into()));
    // A signed-out account gets nothing, and a chat of another account does not exist for it.
    fixture
        .daemon
        .services
        .accounts
        .attest_fixture(Some("user-2"));
    assert_eq!(
        call(
            &fixture,
            &user,
            "personal_resource_list",
            json!({"thread_id": thread})
        ),
        Err("signed_out".into())
    );
    assert_eq!(
        call(
            &fixture,
            &context("user-2"),
            "personal_resource_list",
            json!({"thread_id": thread})
        ),
        Err("not_found".into())
    );
}
