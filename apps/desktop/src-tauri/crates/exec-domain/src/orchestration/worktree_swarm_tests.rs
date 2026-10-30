//! Isolated worktrees against real git repositories in temporary folders.

use super::worktree_swarm::{
    create_rsi_child_worktree, port_offset, prune_rsi_worktree, snapshot_rsi_result,
    sweep_orphaned_rsi_dirs, RsiWorktreeSpec,
};
use super::worktree_swarm_fixture::{create, git, parent, read, write};
use crate::paths::{drafts_path_for_worktree, VisibleRoots};

#[tokio::test]
async fn a_child_carries_uncommitted_edits_untracked_files_and_workspace_state() {
    let parent = parent().await;
    let p = &parent.path;
    write(&p.join("src/lib.rs"), "fn main() { dirty(); }\n");
    write(&p.join("notes.txt"), "untracked");
    write(&p.join(".exec/plans/plan.md"), "the plan");
    write(&p.join("canvases/hero/index.json"), "{}");
    write(&p.join("canvases/local/lock.sock"), "lock");
    write(&p.join(".env"), "KEY=1");
    write(&p.join("node_modules/pkg/index.js"), "x");
    write(&p.join(".exec/runs/r1/state"), "private");
    let drafts = drafts_path_for_worktree(p).unwrap();
    write(&drafts.join("canvases/unsaved/index.json"), "draft");

    let child = create(&parent, "w1", 0, None).await;

    let c = &child.child_worktree_path;
    assert_eq!(read(&c.join("src/lib.rs")), "fn main() { dirty(); }\n");
    assert_eq!(read(&c.join("notes.txt")), "untracked");
    assert_eq!(read(&c.join(".exec/plans/plan.md")), "the plan");
    assert_eq!(read(&c.join("canvases/hero/index.json")), "{}");
    assert!(
        !c.join("canvases/local").exists(),
        "lock sockets are never cloned"
    );
    assert_eq!(read(&c.join(".env")), "KEY=1");
    assert_eq!(read(&c.join("node_modules/pkg/index.js")), "x");
    assert!(
        !c.join(".exec/runs").exists(),
        "a run's private files stay with the run"
    );
    assert_eq!(
        read(&child.child_drafts_path.join("canvases/unsaved/index.json")),
        "draft"
    );
    assert_eq!(child.port_offset, 10);
    assert!(c.starts_with(parent.roots.worktrees.join(".rsi/run_1")));
    // The parent is untouched.
    assert_eq!(read(&p.join("src/lib.rs")), "fn main() { dirty(); }\n");
    assert_eq!(git(p, &["status", "--porcelain"]).await.lines().count(), 4);
}

#[tokio::test]
async fn the_seed_is_committed_so_a_worker_diff_holds_only_its_own_changes() {
    let parent = parent().await;
    write(&parent.path.join("src/lib.rs"), "fn main() { dirty(); }\n");
    let child = create(&parent, "w1", 0, None).await;
    let c = &child.child_worktree_path;
    assert_eq!(
        git(c, &["rev-parse", "HEAD"]).await.trim(),
        child.seed_commit_sha
    );
    assert_eq!(
        git(c, &["rev-parse", "HEAD~1"]).await.trim(),
        child.base_commit_sha
    );

    write(&c.join("src/lib.rs"), "fn main() { dirty(); fast(); }\n");
    let result = snapshot_rsi_result(c, "/root/w1").await.unwrap();

    let names = git(c, &["diff", "--name-only", &child.seed_commit_sha, &result]).await;
    assert_eq!(names.trim(), "src/lib.rs");
    assert_ne!(result, child.seed_commit_sha);
}

#[tokio::test]
async fn four_children_get_ports_and_a_fifth_slot_is_refused() {
    let parent = parent().await;
    let mut offsets = Vec::new();
    for slot in 0..4 {
        offsets.push(
            create(&parent, &format!("w{slot}"), slot, None)
                .await
                .port_offset,
        );
    }
    assert_eq!(offsets, [10, 20, 30, 40]);
    assert_eq!(port_offset(4), None);
    let refused = create_rsi_child_worktree(&RsiWorktreeSpec {
        visible_roots: &parent.roots,
        parent_worktree: &parent.path,
        run_id: "run_1",
        worker_id: "w4",
        slot_index: 4,
        base_commit_sha: None,
    })
    .await
    .unwrap_err();
    assert_eq!(refused.code, "worktree_cohort_full");
    assert!(refused.retryable);
}

#[tokio::test]
async fn a_child_can_branch_from_an_earlier_commit_and_a_bad_base_leaves_nothing() {
    let parent = parent().await;
    let first = git(&parent.path, &["rev-parse", "HEAD"])
        .await
        .trim()
        .to_string();
    write(&parent.path.join("src/lib.rs"), "fn second() {}\n");
    git(
        &parent.path,
        &[
            "-c",
            "user.name=T",
            "-c",
            "user.email=t@t",
            "commit",
            "-q",
            "-am",
            "two",
        ],
    )
    .await;

    let child = create(&parent, "w1", 0, Some(&first[..10])).await;
    assert_eq!(child.base_commit_sha, first);
    assert_eq!(
        read(&child.child_worktree_path.join("src/lib.rs")),
        "fn main() {}\n"
    );

    for bad in ["deadbeefdeadbeef", "--output=x", "ABCDEF1"] {
        let error = create_rsi_child_worktree(&RsiWorktreeSpec {
            visible_roots: &parent.roots,
            parent_worktree: &parent.path,
            run_id: "run_2",
            worker_id: "w1",
            slot_index: 0,
            base_commit_sha: Some(bad),
        })
        .await
        .unwrap_err();
        assert_eq!(error.code, "invalid_base_commit", "{bad}");
    }
    assert!(!parent.roots.worktrees.join(".rsi/run_2").exists());
}

#[tokio::test]
async fn a_sweep_removes_only_runs_that_are_not_live() {
    let parent = parent().await;
    let live = create(&parent, "w1", 0, None).await;
    let dead = parent.roots.worktrees.join(".rsi/run_dead/w1");
    write(&dead.join("f"), "x");
    write(&parent.roots.drafts.join(".rsi/run_dead/w1/f"), "x");

    let keep = std::collections::HashSet::from(["run_1".to_string()]);
    let removed = sweep_orphaned_rsi_dirs(&parent.roots, &keep).unwrap();

    assert_eq!(removed, 2, "the dead run's worktree and drafts folders");
    assert!(!dead.exists() && live.child_worktree_path.exists());
    let none = std::collections::HashSet::new();
    assert_eq!(sweep_orphaned_rsi_dirs(&parent.roots, &none).unwrap(), 1);
    assert_eq!(
        git(&parent.path, &["worktree", "list"])
            .await
            .lines()
            .count(),
        1,
        "sweeping an orphaned run also retires git's worktree record"
    );
    let empty = VisibleRoots::from_home(tempfile::tempdir().unwrap().path());
    assert_eq!(sweep_orphaned_rsi_dirs(&empty, &none).unwrap(), 0);
}

#[tokio::test]
async fn pruning_one_child_leaves_its_siblings_and_git_forgets_only_it() {
    let parent = parent().await;
    let (gone, kept) = (
        create(&parent, "w1", 0, None).await,
        create(&parent, "w2", 1, None).await,
    );

    prune_rsi_worktree(&parent.path, &gone.child_worktree_path)
        .await
        .unwrap();

    assert!(!gone.child_worktree_path.exists());
    assert!(!gone.child_drafts_path.exists());
    assert!(kept.child_worktree_path.join("src/lib.rs").exists());
    let listed = git(&parent.path, &["worktree", "list", "--porcelain"]).await;
    assert!(!listed.contains(gone.child_worktree_path.to_str().unwrap()));
    assert!(listed.contains(kept.child_worktree_path.to_str().unwrap()));
    // Pruning what is already gone is not an error: cleanup is repeated until it holds.
    prune_rsi_worktree(&parent.path, &gone.child_worktree_path)
        .await
        .unwrap();
    prune_rsi_worktree(&parent.path, &kept.child_worktree_path)
        .await
        .unwrap();
    assert!(!parent.roots.worktrees.join(".rsi/run_1").exists());
    assert!(!parent.roots.drafts.join(".rsi/run_1").exists());
}

#[tokio::test]
async fn pruning_reports_a_drafts_deletion_failure_instead_of_success() {
    let parent = parent().await;
    let child = create(&parent, "w1", 0, None).await;
    write(&child.child_drafts_path, "not a directory");

    let failure = prune_rsi_worktree(&parent.path, &child.child_worktree_path)
        .await
        .expect_err("pruning must report drafts that could not be deleted");

    assert_eq!(failure.code, "prune_failed");
    assert!(child.child_drafts_path.is_file());
    assert!(!child.child_worktree_path.exists());
}

#[tokio::test]
async fn pruning_reports_an_unregistered_child_that_cannot_be_deleted() {
    let parent = parent().await;
    let child = parent.roots.worktrees.join(".rsi/run_1/w1");
    write(&child, "not a directory");

    let failure = prune_rsi_worktree(&parent.path, &child)
        .await
        .expect_err("an absent Git record does not mean the folder is gone");

    assert_eq!(failure.code, "prune_failed");
    assert!(child.is_file());
}

#[tokio::test]
async fn pruning_cleans_an_unregistered_folder_and_can_be_repeated() {
    let parent = parent().await;
    let child = parent.roots.worktrees.join(".rsi/run_1/w1");
    let drafts = drafts_path_for_worktree(&child).unwrap();
    write(&child.join("leftover"), "worktree");
    write(&drafts.join("leftover"), "draft");

    for _ in 0..2 {
        prune_rsi_worktree(&parent.path, &child).await.unwrap();
        assert!(!child.exists());
        assert!(!drafts.exists());
    }
}

#[tokio::test]
async fn pruning_does_not_delete_a_worktree_that_git_could_not_remove() {
    let parent = parent().await;
    let child = create(&parent, "w1", 0, None).await;
    git(
        &parent.path,
        &[
            "worktree",
            "lock",
            child.child_worktree_path.to_str().unwrap(),
        ],
    )
    .await;

    let failure = prune_rsi_worktree(&parent.path, &child.child_worktree_path)
        .await
        .expect_err("a locked registered worktree must not be silently deleted");

    assert_eq!(failure.code, "prune_failed");
    assert!(child.child_worktree_path.join("src/lib.rs").exists());
}
