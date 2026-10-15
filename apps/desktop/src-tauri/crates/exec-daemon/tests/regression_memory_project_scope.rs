//! Native UI aliases must denote the canonical note scope, never a second project.
#[path = "support/native_account.rs"]
mod native_account;
use exec_daemon::{
    boot::boot,
    dispatch::{dispatch_unary, RequestContext},
};
use exec_domain::{
    store::{PublicUser, Repository},
    VerifiedPrincipal,
};
use exec_memory_protocol::{MemoryOp, MemoryStatus};
use exec_memoryd::notes::{Note, NoteScope, Revision};
use serde_json::{json, Value};
use std::{fs, process::Command};

#[test]
fn native_ui_project_aliases_reach_the_same_notes_and_project_option() {
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path().canonicalize().unwrap();
    native_account::initialize(&data, "scope-owner");
    let checkout = temp.path().join("qa project");
    assert!(Command::new("git")
        .args(["init", "--quiet"])
        .arg(&checkout)
        .status()
        .unwrap()
        .success());
    let checkout = checkout.canonicalize().unwrap();
    let path = checkout.to_str().unwrap();
    let canonical = exec_memoryd::resolve_memory_scope(path).unwrap();
    let time = "2026-10-08T10:00:00Z";
    let note = Note {
        id: "mem_ea2db427-d086-4870-abc6-725251e8a263".into(),
        title: "Canonical scope note".into(),
        body: "Use the matching checkout for this project.".into(),
        scope: NoteScope::Project,
        status: MemoryStatus::Active,
        labels: vec![],
        applies_when: None,
        refs: vec![],
        revision: 1,
        created: time.into(),
        updated: time.into(),
        created_by: "user".into(),
        updated_by: "user".into(),
        archived_at: None,
        superseded_by: None,
        unknown_fields: vec![],
        revisions: vec![Revision {
            revision: 1,
            time: time.into(),
            actor: "user".into(),
            via: "ui".into(),
            action: "created".into(),
            note: None,
        }],
    };
    let notes = checkout.join(".exec/memory");
    fs::create_dir_all(&notes).unwrap();
    fs::write(
        notes.join(note.filename()),
        exec_memoryd::notes::render(&note).unwrap(),
    )
    .unwrap();
    let daemon = boot(&data).unwrap();
    daemon
        .services
        .store
        .upsert_user(&PublicUser {
            id: "scope-owner".into(),
            email: "owner@example.com".into(),
            email_verified: true,
            display_name: "Owner".into(),
            given_name: "Owner".into(),
            family_name: String::new(),
            avatar_url: String::new(),
        })
        .unwrap();
    let repository = Repository {
        id: "repository-uuid".into(),
        name: "QA project".into(),
        path: path.into(),
        base_branch: "main".into(),
        origin: "local".into(),
        remote_url: None,
        color: None,
        avatar_url: None,
        created_at: 1,
        updated_at: 1,
    };
    daemon
        .services
        .store
        .insert_repository("scope-owner", &repository)
        .unwrap();
    daemon
        .services
        .runtime
        .block_on(
            daemon
                .services
                .memory
                .manager()
                .query(MemoryOp::ObserveProject {
                    project_id: canonical.clone(),
                    display_name: "QA project".into(),
                    legacy_scope_id: None,
                    root_path: Some(path.into()),
                }),
        )
        .unwrap();
    let context = RequestContext {
        principal: VerifiedPrincipal {
            user_id: "scope-owner".into(),
            organization_id: None,
            organization_role: None,
        },
        subscriber_id: "scope-test".into(),
        delegated_actor: None,
        control: None,
    };
    let invoke = |name: &str, args: Value| dispatch_unary(&daemon.services, &context, name, args);
    assert_eq!(
        invoke("memory_list", json!({"project_id": canonical})).unwrap()["memories"][0]["id"],
        note.id
    );
    assert_eq!(
        invoke(
            "memory_search",
            json!({"project_id": canonical, "query": "Canonical scope"})
        )
        .unwrap()["results"][0]["memory_id"],
        note.id
    );
    let mut failures = vec![];
    for alias in [path, repository.id.as_str()] {
        let list = invoke("memory_list", json!({"project_id": alias})).unwrap();
        if list["memories"][0]["id"] != note.id {
            failures.push(format!("List missed {alias}"));
        }
        let get = invoke(
            "memory_get",
            json!({"project_id": alias, "memory_id": note.id}),
        );
        if get
            .as_ref()
            .ok()
            .is_none_or(|value| value["memory"]["id"] != note.id)
        {
            failures.push(format!("Get missed {alias}"));
        }
        let search = invoke(
            "memory_search",
            json!({"project_id": alias, "query": "Canonical scope"}),
        )
        .unwrap();
        if search["results"]
            .as_array()
            .unwrap()
            .iter()
            .all(|row| row["memory_id"] != note.id)
        {
            failures.push(format!("Search missed {alias}"));
        }
    }
    let projects = invoke("memory_project_list", json!({})).unwrap();
    let project = projects
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["project_id"] == canonical)
        .unwrap();
    if project["scope_aliases"].as_array().is_none_or(|aliases| {
        !aliases.contains(&json!(path)) || !aliases.contains(&json!(repository.id))
    }) {
        failures.push("Project summary omits authorized aliases".into());
    }
    assert!(failures.is_empty(), "{}", failures.join("; "));

    let all = invoke("memory_list", json!({"project_id": null})).unwrap();
    assert!(all["memories"]
        .as_array()
        .unwrap()
        .iter()
        .any(|row| row["id"] == note.id));
    for alias in [path, repository.id.as_str()] {
        let original = invoke(
            "memory_get",
            json!({"project_id": canonical, "memory_id": note.id}),
        )
        .unwrap();
        let updated = invoke("memory_update", json!({"memory_id": note.id,
            "title": "Canonical scope note", "body": "Keep the pinned checkout while editing.",
            "scope_kind": "project", "scope_id": alias, "read_ref": original["memory"]["read_ref"] })).unwrap();
        assert_eq!(updated["scope_id"], canonical);
        assert_eq!(
            updated["path"], original["memory"]["path"],
            "alias resolution cannot change a pinned checkout"
        );
    }
    let other = RequestContext {
        principal: VerifiedPrincipal {
            user_id: "other-owner".into(),
            ..context.principal.clone()
        },
        ..context.clone()
    };
    for alias in [path, repository.id.as_str()] {
        let error = dispatch_unary(
            &daemon.services,
            &other,
            "memory_list",
            json!({"project_id": alias}),
        )
        .unwrap_err();
        assert_eq!(error.code, "unauthorized");
    }
    let foreign_projects =
        dispatch_unary(&daemon.services, &other, "memory_project_list", json!({})).unwrap();
    assert!(foreign_projects
        .as_array()
        .unwrap()
        .iter()
        .all(|project| project["scope_aliases"] == json!([])));
    let unregistered = temp.path().join("unregistered");
    assert!(Command::new("git")
        .args(["init", "--quiet"])
        .arg(&unregistered)
        .status()
        .unwrap()
        .success());
    let error = invoke("memory_candidate_list", json!({"project_id": unregistered})).unwrap_err();
    assert_eq!(error.code, "unauthorized");
}
