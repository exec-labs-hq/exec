//! Plan Board queries over a real store and real plan folders.

use std::fs;
use std::path::Path;

use crate::store::checkouts::ArtifactQueryError;
use crate::store::orchestration::ControlRunRequest;
use crate::store::Store;

const PLAN: &str = include_str!("../../exec/plan/fixtures/valid/feature-planned--plan.md");

pub(crate) struct Fixture {
    pub(crate) store: Store,
    pub(crate) repository: tempfile::TempDir,
    pub(crate) worktree: tempfile::TempDir,
}

/// One user's repository, one worktree chat (`thread-1`) in it, and a second user.
pub(crate) fn fixture() -> Fixture {
    let repository = tempfile::tempdir().unwrap();
    let worktree = tempfile::tempdir().unwrap();
    let store = Store::open_in_memory().unwrap();
    let repo_path = repository.path().to_str().unwrap();
    let tree_path = worktree.path().to_str().unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(&format!(
            "INSERT INTO users(id,email,updated_at,last_seen_at)
               VALUES('user-1','a@example.com',1,1),('user-2','b@example.com',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
               VALUES('repo-1','user-1','Exec','local','{repo_path}','main',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
               VALUES('thread-1','repo-1','user-1','Plan',1,1,1,'feature/x','{tree_path}');
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at)
               VALUES('conversation-1','thread-1','user-1','Plan','codex','generated',1,1);"
        ))
        .unwrap();
    Fixture {
        store,
        repository,
        worktree,
    }
}

pub(crate) fn put(root: &Path, folder: &str, file: &str, text: &str) {
    let directory = root.join(".exec/plans").join(folder);
    fs::create_dir_all(&directory).unwrap();
    fs::write(directory.join(file), text).unwrap();
}

pub(crate) fn plan(status: &str, updated: &str) -> String {
    PLAN.replace("status: planned", &format!("status: {status}"))
        .replace("2026-10-02T14:02:00Z", updated)
}

#[test]
fn one_card_per_folder_across_the_repository_and_its_worktrees() {
    let f = fixture();
    put(
        f.repository.path(),
        "EXE-42-port",
        "plan.md",
        &plan("planned", "2026-10-02T10:00:00Z"),
    );
    put(
        f.worktree.path(),
        "EXE-42-port",
        "plan.md",
        &plan("building", "2026-10-02T12:00:00Z"),
    );
    put(
        f.worktree.path(),
        "EXE-43-other",
        "plan.md",
        &plan("planned", "2026-10-02T09:00:00Z").replace("EXE-42", "EXE-43"),
    );

    let board = f.store.plan_board("user-1", "repo-1").unwrap();

    assert_eq!(board.project_name, "Exec");
    let lanes: Vec<_> = board
        .items
        .iter()
        .map(|i| (i.folder.as_str(), i.lane.as_str()))
        .collect();
    assert_eq!(
        lanes,
        [("EXE-42-port", "building"), ("EXE-43-other", "planned")]
    );
    assert!(!board.truncated);
    let json = serde_json::to_string(&board).unwrap();
    for hidden in [
        f.repository.path().to_str().unwrap(),
        f.worktree.path().to_str().unwrap(),
        "feature/x",
    ] {
        assert!(!json.contains(hidden), "{hidden}");
    }
}

#[test]
fn a_plan_links_only_to_the_chat_of_the_goal_that_reserved_its_folder() {
    let f = fixture();
    let run_id = f
        .store
        .ensure_control_run(ControlRunRequest {
            user_id: "user-1",
            thread_id: "thread-1",
            conversation_id: "conversation-1",
            objective: "Make the websocket port follow the dev server port",
            now_ms: 1_700_000_000_000,
        })
        .unwrap()
        .run_id;
    let artifacts = f
        .store
        .provision_run_planning("user-1", &run_id, "Make the port follow.")
        .unwrap();
    let owned = Path::new(&artifacts.directory)
        .file_name()
        .unwrap()
        .to_str()
        .unwrap();
    // A teammate's plan that happens to use the same key, and an unrelated one.
    put(
        f.repository.path(),
        "EXE-1-teammate-plan",
        "plan.md",
        &plan("planned", "2026-10-02T10:00:00Z").replace("EXE-42", "EXE-1"),
    );
    put(
        f.repository.path(),
        "EXE-77-nobody",
        "plan.md",
        &plan("planned", "2026-10-02T09:00:00Z").replace("EXE-42", "EXE-77"),
    );

    let board = f.store.plan_board("user-1", "repo-1").unwrap();
    let thread = |folder: &str| {
        board
            .items
            .iter()
            .find(|i| i.folder == folder)
            .unwrap()
            .thread_id
            .clone()
    };

    assert_eq!(thread(owned).as_deref(), Some("thread-1"));
    assert_eq!(thread("EXE-1-teammate-plan"), None);
    assert_eq!(thread("EXE-77-nobody"), None);
}

#[test]
fn another_users_repository_is_unavailable() {
    let f = fixture();
    for result in [
        f.store.plan_board("user-2", "repo-1").map(drop),
        f.store.plan_board("user-1", "missing").map(drop),
        f.store
            .plan_file("user-2", "repo-1", "EXE-1-a", "plan.md")
            .map(drop),
    ] {
        assert_eq!(result, Err(ArtifactQueryError::RepositoryUnavailable));
    }
}

#[test]
fn a_removed_thread_no_longer_contributes_its_worktree() {
    let f = fixture();
    put(
        f.worktree.path(),
        "EXE-5-gone",
        "plan.md",
        &plan("planned", "2026-10-02T09:00:00Z").replace("EXE-42", "EXE-5"),
    );
    assert_eq!(
        f.store.plan_board("user-1", "repo-1").unwrap().items.len(),
        1
    );

    f.store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE threads SET deleted_at = 5 WHERE id = 'thread-1'",
            [],
        )
        .unwrap();

    assert!(f
        .store
        .plan_board("user-1", "repo-1")
        .unwrap()
        .items
        .is_empty());
}

#[test]
fn files_are_read_by_validated_names_only() {
    let f = fixture();
    put(
        f.worktree.path(),
        "EXE-42-port",
        "plan.md",
        &plan("planned", "2026-10-02T10:00:00Z"),
    );
    put(
        f.worktree.path(),
        "EXE-42-port",
        "request.md",
        "the request\n",
    );
    fs::write(f.worktree.path().join("secret.md"), "secret").unwrap();

    assert_eq!(
        f.store
            .plan_file("user-1", "repo-1", "EXE-42-port", "request.md")
            .unwrap(),
        "the request\n"
    );
    let invalid = ArtifactQueryError::InvalidArgument;
    let missing = ArtifactQueryError::FileUnavailable;
    for (folder, file, expected) in [
        ("EXE-42-port", "../../secret.md", &invalid),
        ("EXE-42-port", "/etc/passwd", &invalid),
        ("EXE-42-port", "notes.md", &invalid),
        ("../x", "plan.md", &invalid),
        ("EXE-42-port/..", "plan.md", &invalid),
        ("EXE-99-missing", "plan.md", &missing),
        ("EXE-42-port", "technical-prd-01-x.md", &missing),
    ] {
        let read = f.store.plan_file("user-1", "repo-1", folder, file);
        assert_eq!(read.unwrap_err(), *expected, "{folder} {file}");
    }
}

#[test]
fn open_in_editor_targets_the_chat_whose_worktree_holds_the_shown_copy() {
    let f = fixture();
    put(
        f.repository.path(),
        "EXE-42-port",
        "plan.md",
        &plan("planned", "2026-10-02T10:00:00Z"),
    );
    put(
        f.worktree.path(),
        "EXE-42-port",
        "plan.md",
        &plan("building", "2026-10-02T09:00:00Z"),
    );
    let set_modified = |root: &Path, seconds: u64| {
        fs::File::options()
            .write(true)
            .open(root.join(".exec/plans/EXE-42-port/plan.md"))
            .unwrap()
            .set_modified(
                std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_800_000_000 + seconds),
            )
            .unwrap();
    };
    let shown = |f: &Fixture| {
        let item = f
            .store
            .plan_board("user-1", "repo-1")
            .unwrap()
            .items
            .remove(0);
        (item.lane, item.workspace_thread_id)
    };

    // The worktree copy was edited last, so its chat is where it opens.
    set_modified(f.repository.path(), 10);
    set_modified(f.worktree.path(), 20);
    assert_eq!(
        shown(&f),
        ("building".to_string(), Some("thread-1".to_string()))
    );

    // The repository copy wins, and no chat works in the repository itself.
    set_modified(f.repository.path(), 30);
    assert_eq!(shown(&f), ("planned".to_string(), None));
}
