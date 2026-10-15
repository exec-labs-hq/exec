use std::fs;

use exec_domain::VerifiedPrincipal;

use super::{PlanBoardArgs, PlanFileArgs};
use crate::dispatch::RequestContext;

const PLAN: &str = "---\nexec: plan/v1\nid: EXE-1\nkind: feature\nstatus: planned\ntitle: Port config\nsummary: One port source\nupdated: 2026-10-02T14:02:00Z\n---\n\n> Human approval required. Not approved yet.\n\n# Plan: x\n\n## Checklist\n\n<!-- exec-checklist:v1 agent-managed -->\n- [ ] C1 Add module\n";

fn context(user: &str) -> RequestContext {
    RequestContext {
        principal: VerifiedPrincipal {
            user_id: user.to_string(),
            organization_id: None,
            organization_role: None,
        },
        subscriber_id: "test-subscriber".to_string(),
        delegated_actor: None,
        control: None,
    }
}

/// Struct fields drop in declaration order, so the daemon releases its files
/// before the temporary directory is removed.
struct Seeded {
    daemon: crate::boot::Daemon,
    guard: tempfile::TempDir,
}

fn seeded() -> Seeded {
    let guard = tempfile::tempdir().unwrap();
    let scratch = guard.path().to_path_buf();
    let repository = scratch.join("repository");
    fs::create_dir_all(repository.join(".exec/plans/EXE-1-port")).unwrap();
    fs::write(repository.join(".exec/plans/EXE-1-port/plan.md"), PLAN).unwrap();
    fs::write(
        repository.join(".exec/plans/EXE-1-port/request.md"),
        "the request\n",
    )
    .unwrap();
    let daemon = crate::boot::boot(&scratch.join("data")).unwrap();
    daemon
        .services
        .store
        .lock_connection()
        .unwrap()
        .execute_batch(&format!(
            "INSERT INTO users(id,email,updated_at,last_seen_at)
               VALUES('user-1','a@example.test',1,1),('user-2','b@example.test',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
               VALUES('repo-1','user-1','Exec','local','{}','main',1,1);",
            repository.display()
        ))
        .unwrap();
    Seeded { daemon, guard }
}

fn call(
    daemon: &crate::boot::Daemon,
    user: &str,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, String> {
    super::dispatch(&daemon.services, &context(user), name, payload).map_err(|e| e.code.to_string())
}

#[test]
fn requests_are_strict_and_never_accept_a_path() {
    assert!(
        serde_json::from_value::<PlanBoardArgs>(serde_json::json!({"repository_id": "r"})).is_ok()
    );
    for bad in [
        serde_json::json!({"repository_id": "r", "path": "/tmp"}),
        serde_json::json!({"repository_id": "r", "worktree_path": "/tmp"}),
    ] {
        assert!(serde_json::from_value::<PlanBoardArgs>(bad).is_err());
    }
    assert!(serde_json::from_value::<PlanFileArgs>(serde_json::json!({
        "repository_id": "r", "folder": "EXE-1-a", "file": "plan.md", "extra": 1
    }))
    .is_err());
}

#[test]
fn both_operations_serve_owned_plans_without_a_path() {
    let fixture = seeded();
    let (daemon, scratch) = (&fixture.daemon, fixture.guard.path());

    let board = call(
        daemon,
        "user-1",
        "plan_board_list",
        serde_json::json!({"repository_id": "repo-1"}),
    )
    .unwrap();
    assert_eq!(board["project_name"], "Exec");
    assert_eq!(board["items"][0]["lane"], "planned");
    assert_eq!(board["items"][0]["checklist_total"], 1);
    assert!(!board.to_string().contains(scratch.to_str().unwrap()));

    let file = call(
        daemon,
        "user-1",
        "plan_file_read",
        serde_json::json!({
            "repository_id": "repo-1", "folder": "EXE-1-port", "file": "request.md"
        }),
    )
    .unwrap();
    assert_eq!(file["text"], "the request\n");
    assert!(board["items"][0]["files"][0]["revision"]
        .as_str()
        .is_some_and(|revision| !revision.is_empty()));
    assert_eq!(board["items"][0]["files"][0]["label"], "Plan");
    assert!(board["items"][0].get("harness_id").is_none());
    assert!(call(
        daemon,
        "user-1",
        "plan_dashboard_read",
        serde_json::json!({"repository_id": "repo-1", "highlight_folder": null}),
    )
    .is_err());
}

#[test]
fn bad_names_and_other_owners_are_refused_with_distinct_codes() {
    let fixture = seeded();
    let (daemon, scratch) = (&fixture.daemon, fixture.guard.path());
    fs::write(scratch.join("secret.md"), "secret").unwrap();
    let read = |user: &str, folder: &str, file: &str| {
        call(
            daemon,
            user,
            "plan_file_read",
            serde_json::json!({
                "repository_id": "repo-1", "folder": folder, "file": file
            }),
        )
    };

    for (folder, file) in [
        ("EXE-1-port", "../../secret.md"),
        ("../x", "plan.md"),
        ("EXE-1-port", "/etc/passwd"),
        ("EXE-1-port", "notes.md"),
    ] {
        assert_eq!(
            read("user-1", folder, file).unwrap_err(),
            "invalid_request",
            "{folder} {file}"
        );
    }
    assert_eq!(
        read("user-1", "EXE-9-none", "plan.md").unwrap_err(),
        "plan_file_unavailable"
    );
    assert_eq!(
        read("user-2", "EXE-1-port", "plan.md").unwrap_err(),
        "repository_unavailable"
    );
    assert_eq!(
        call(
            daemon,
            "user-1",
            "plan_board_list",
            serde_json::json!({"repository_id": "repo-1", "path": "/tmp"})
        )
        .unwrap_err(),
        "invalid_request"
    );
}
