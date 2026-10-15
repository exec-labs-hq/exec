use std::fs;

use exec_domain::VerifiedPrincipal;

use super::{PlanArgs, WorkspaceArgs};
use crate::dispatch::RequestContext;

const REPORT: &str = "---\nexec: review/v1\nid: 20261003-143015-ab12\nplan: EXE-1-port\nreviewer: Codex / GPT-5 / High\nreviewed: 2026-10-03T14:30:15Z\nsummary: One open finding.\n---\n\n## Findings\n\n<!-- exec-review:v1 agent-managed -->\n- [ ] R1 high Port is hard-coded\n  - Location: src/port.ts:3\n";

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

/// One repository whose own checkout holds one report, and a chat working there.
fn seeded() -> Seeded {
    let guard = tempfile::tempdir().unwrap();
    let scratch = guard.path().to_path_buf();
    let repository = scratch.join("repository");
    fs::create_dir_all(repository.join(".exec/reviews")).unwrap();
    fs::write(
        repository.join(".exec/reviews/20261003-143015-ab12.md"),
        REPORT,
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
               VALUES('repo-1','user-1','Exec','local','{path}','main',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
               VALUES('thread-1','repo-1','user-1','Main',1,1,1,'main','{path}');",
            path = repository.display()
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
    let workspace = serde_json::json!({"repository_id": "r", "thread_id": "t"});
    assert!(serde_json::from_value::<WorkspaceArgs>(workspace).is_ok());
    for bad in [
        serde_json::json!({"repository_id": "r", "thread_id": "t", "path": "/tmp"}),
        serde_json::json!({"repository_id": "r"}),
    ] {
        assert!(serde_json::from_value::<WorkspaceArgs>(bad).is_err());
    }
    assert!(serde_json::from_value::<PlanArgs>(serde_json::json!({
        "repository_id": "r", "folder": "EXE-1-a", "worktree_path": "/tmp"
    }))
    .is_err());
}

#[test]
fn both_operations_serve_owned_reviews_without_a_path() {
    let fixture = seeded();
    let (daemon, scratch) = (&fixture.daemon, fixture.guard.path());

    let workspace = call(
        daemon,
        "user-1",
        "review_workspace_list",
        serde_json::json!({"repository_id": "repo-1", "thread_id": "thread-1"}),
    )
    .unwrap();
    let plan = call(
        daemon,
        "user-1",
        "review_plan_list",
        serde_json::json!({"repository_id": "repo-1", "folder": "EXE-1-port"}),
    )
    .unwrap();

    for result in [&workspace, &plan] {
        let report = &result["reports"][0];
        assert_eq!(report["file"], "20261003-143015-ab12.md");
        assert_eq!(report["open_count"], 1);
        assert_eq!(report["findings"][0]["path"], "src/port.ts");
        assert_eq!(report["findings"][0]["line"], 3);
        assert!(!result.to_string().contains(scratch.to_str().unwrap()));
    }
    assert_eq!(workspace["plan_folder"], serde_json::Value::Null);
}

#[test]
fn bad_names_and_other_owners_are_refused_with_distinct_codes() {
    let fixture = seeded();
    let daemon = &fixture.daemon;
    let workspace = |user: &str, thread: &str| {
        call(
            daemon,
            user,
            "review_workspace_list",
            serde_json::json!({"repository_id": "repo-1", "thread_id": thread}),
        )
        .unwrap_err()
    };

    assert_eq!(
        call(
            daemon,
            "user-1",
            "review_plan_list",
            serde_json::json!({"repository_id": "repo-1", "folder": "../x"}),
        )
        .unwrap_err(),
        "invalid_request"
    );
    assert_eq!(workspace("user-1", "thread-9"), "workspace_unavailable");
    assert_eq!(workspace("user-2", "thread-1"), "repository_unavailable");
}
