//! Review report queries over a real store and real report files.

use std::fs;
use std::path::Path;

use crate::store::checkouts::ArtifactQueryError;
use crate::store::orchestration::ControlRunRequest;
use crate::store::plans::board_tests::{fixture, plan, put};

/// A valid report with one open and one resolved finding.
fn report(id: &str, plan: &str) -> String {
    format!(
        "---
exec: review/v1
id: {id}
plan: {plan}
reviewer: Codex / GPT-5 / High
reviewed: 2026-10-03T14:30:15Z
summary: One open finding.
---

## Findings

<!-- exec-review:v1 agent-managed -->
- [ ] R1 high Session token never expires
  - Location: src/session.ts:42
- [x] R2 low Unused import
"
    )
}

fn put_report(checkout: &Path, id: &str, plan: &str) {
    let directory = checkout.join(".exec/reviews");
    fs::create_dir_all(&directory).unwrap();
    fs::write(directory.join(format!("{id}.md")), report(id, plan)).unwrap();
}

fn ids(reports: &[crate::exec::review::view::ReviewReportView]) -> Vec<&str> {
    reports.iter().map(|report| report.id.as_str()).collect()
}

#[test]
fn a_workspace_lists_its_own_reviews_and_the_plan_it_is_building() {
    let f = fixture();
    let run_id = f
        .store
        .ensure_control_run(ControlRunRequest {
            user_id: "user-1",
            thread_id: "thread-1",
            conversation_id: "conversation-1",
            objective: "Make the port follow",
            now_ms: 1_700_000_000_000,
        })
        .unwrap()
        .run_id;
    let artifacts = f
        .store
        .provision_run_planning("user-1", &run_id, "Make the port follow.")
        .unwrap();
    let folder = Path::new(&artifacts.directory)
        .file_name()
        .unwrap()
        .to_str()
        .unwrap()
        .to_string();
    // The base branch's old review is in both checkouts; it is earlier work.
    put_report(f.repository.path(), "20261001-090000-base", "none");
    put_report(f.worktree.path(), "20261001-090000-base", "none");
    put_report(f.worktree.path(), "20261002-090000-aaaa", &folder);
    put_report(f.worktree.path(), "20261003-090000-bbbb", &folder);

    let reviews = f
        .store
        .workspace_reviews("user-1", "repo-1", "thread-1")
        .unwrap();

    assert_eq!(reviews.plan_folder.as_deref(), Some(folder.as_str()));
    assert_eq!(
        ids(&reviews.reports),
        ["20261003-090000-bbbb", "20261002-090000-aaaa"]
    );
    let newest = &reviews.reports[0];
    assert_eq!((newest.open_count, newest.findings.len()), (1, 2));
    assert_eq!(newest.findings[0].path.as_deref(), Some("src/session.ts"));
    assert_eq!(newest.findings[0].line, Some(42));
}

#[test]
fn a_chat_in_the_repository_checkout_lists_every_review_there() {
    let f = fixture();
    let root = f.repository.path().to_str().unwrap().to_string();
    f.store
        .lock_connection()
        .unwrap()
        .execute(
            "INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
             VALUES('thread-root','repo-1','user-1','Main',1,1,1,'main',?1)",
            [format!("{root}/")],
        )
        .unwrap();
    put_report(f.repository.path(), "20261001-090000-base", "none");

    let reviews = f
        .store
        .workspace_reviews("user-1", "repo-1", "thread-root")
        .unwrap();

    assert_eq!(ids(&reviews.reports), ["20261001-090000-base"]);
    assert_eq!(reviews.plan_folder, None);
}

#[test]
fn a_workspace_must_be_the_users_active_chat_in_that_repository() {
    let f = fixture();
    let unavailable = |user: &str, repository: &str, thread: &str| {
        f.store
            .workspace_reviews(user, repository, thread)
            .unwrap_err()
    };

    assert_eq!(
        unavailable("user-1", "repo-1", "thread-missing"),
        ArtifactQueryError::WorkspaceUnavailable
    );
    assert_eq!(
        unavailable("user-2", "repo-1", "thread-1"),
        ArtifactQueryError::RepositoryUnavailable
    );
    f.store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE threads SET state='archived' WHERE id='thread-1'",
            [],
        )
        .unwrap();
    assert_eq!(
        unavailable("user-1", "repo-1", "thread-1"),
        ArtifactQueryError::WorkspaceUnavailable
    );
}

#[test]
fn a_plan_lists_its_reviews_from_every_checkout_and_its_card_shows_the_newest() {
    let f = fixture();
    put(
        f.repository.path(),
        "EXE-42-port",
        "plan.md",
        &plan("building", "2026-10-02T10:00:00Z"),
    );
    put_report(f.repository.path(), "20261001-090000-aaaa", "EXE-42-port");
    put_report(f.worktree.path(), "20261002-090000-bbbb", "EXE-42-port");
    put_report(f.worktree.path(), "20261003-090000-cccc", "EXE-7-other");

    let reviews = f
        .store
        .plan_reviews("user-1", "repo-1", "EXE-42-port")
        .unwrap();
    let board = f.store.plan_board("user-1", "repo-1").unwrap();

    assert_eq!(
        ids(&reviews.reports),
        ["20261002-090000-bbbb", "20261001-090000-aaaa"]
    );
    let digest = board.items[0].latest_review.as_ref().unwrap();
    assert_eq!(digest.id, "20261002-090000-bbbb");
    assert_eq!((digest.open_count, digest.total_count), (1, 2));
    assert_eq!(
        f.store.plan_reviews("user-1", "repo-1", "../x"),
        Err(ArtifactQueryError::InvalidArgument)
    );
}
