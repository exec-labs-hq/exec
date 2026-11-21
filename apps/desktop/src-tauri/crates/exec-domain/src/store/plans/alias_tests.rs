//! Checkout path aliasing and multi-checkout resolution agreement for plans.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};

use crate::store::checkouts::repository_checkouts;
use crate::store::plans::board_tests::{plan, put};
use crate::store::Store;

struct TempAliasDir {
    non_canonical: PathBuf,
}

impl Drop for TempAliasDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.non_canonical);
    }
}

fn temp_alias_dir(prefix: &str) -> (TempAliasDir, PathBuf) {
    let non_canonical = std::env::temp_dir().join(format!("{prefix}-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&non_canonical).unwrap();
    let canonical = non_canonical.canonicalize().unwrap();
    (TempAliasDir { non_canonical }, canonical)
}

fn set_plan_mtime(root: &Path, folder: &str, seconds: u64) {
    fs::File::options()
        .write(true)
        .open(root.join(".exec/plans").join(folder).join("plan.md"))
        .unwrap()
        .set_modified(UNIX_EPOCH + Duration::from_secs(1_800_000_000 + seconds))
        .unwrap();
}

#[cfg(target_os = "macos")]
#[test]
fn aliased_checkout_paths_deduplicate_and_preserve_workspace_thread_id() {
    let (repo_guard, canonical_repo) = temp_alias_dir("exec-alias-repo");
    assert_ne!(repo_guard.non_canonical, canonical_repo);
    put(
        &canonical_repo,
        "EXE-1-test",
        "plan.md",
        &plan("planned", "2026-10-02T10:00:00Z").replace("EXE-42", "EXE-1"),
    );

    let store = Store::open_in_memory().unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(&format!(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@example.com',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
               VALUES('repo-1','user-1','Exec','local','{non_canon}','main',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
               VALUES('thread-old','repo-1','user-1','Older',2,1,1,'main','{non_canon}'),
                     ('thread-1','repo-1','user-1','Active',9,1,1,'main','{canon}');",
            non_canon = repo_guard.non_canonical.display(),
            canon = canonical_repo.display(),
        ))
        .unwrap();

    let checkouts = {
        let conn = store.lock_connection().unwrap();
        repository_checkouts(&conn, "repo-1").unwrap()
    };
    assert_eq!(checkouts.paths.len(), 1);
    assert_eq!(checkouts.threads, vec![Some("thread-1".to_string())]);

    let board = store.plan_board("user-1", "repo-1").unwrap();
    assert_eq!(board.items.len(), 1);
    assert_eq!(
        board.items[0].workspace_thread_id.as_deref(),
        Some("thread-1")
    );
}

#[test]
fn board_file_reader_and_editor_resolve_the_same_winning_checkout() {
    let repo = tempfile::tempdir().unwrap();
    let tree_a = tempfile::tempdir().unwrap();
    let tree_b = tempfile::tempdir().unwrap();
    let store = Store::open_in_memory().unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(&format!(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@example.com',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
               VALUES('repo-1','user-1','Exec','local','{repo}','main',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
               VALUES('thread-a','repo-1','user-1','A',1,1,1,'feat/a','{a}'),
                     ('thread-b','repo-1','user-1','B',2,1,1,'feat/b','{b}');",
            repo = repo.path().display(),
            a = tree_a.path().display(),
            b = tree_b.path().display(),
        ))
        .unwrap();

    for (root, status, marker) in [
        (repo.path(), "planned", "from-repo\n"),
        (tree_a.path(), "building", "from-tree-a\n"),
        (tree_b.path(), "reviewing", "from-tree-b\n"),
    ] {
        put(
            root,
            "EXE-42-port",
            "plan.md",
            &plan(status, "2026-10-02T10:00:00Z"),
        );
        put(root, "EXE-42-port", "request.md", marker);
    }

    let cases = [
        ((10, 30, 20), "building", Some("thread-a"), "from-tree-a\n"),
        ((10, 30, 40), "reviewing", Some("thread-b"), "from-tree-b\n"),
        ((50, 30, 40), "planned", None, "from-repo\n"),
    ];
    for ((m_repo, m_a, m_b), expected_lane, expected_thread, expected_request) in cases {
        set_plan_mtime(repo.path(), "EXE-42-port", m_repo);
        set_plan_mtime(tree_a.path(), "EXE-42-port", m_a);
        set_plan_mtime(tree_b.path(), "EXE-42-port", m_b);

        let board = store.plan_board("user-1", "repo-1").unwrap();
        assert_eq!(board.items.len(), 1);
        let card = &board.items[0];
        assert_eq!(card.lane, expected_lane);
        assert_eq!(card.workspace_thread_id.as_deref(), expected_thread);
        let request = store
            .plan_file("user-1", "repo-1", "EXE-42-port", "request.md")
            .unwrap();
        assert_eq!(request, expected_request);
    }
}
