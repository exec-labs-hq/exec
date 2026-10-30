//! Promoting a winner and pruning the cohort, against real git repositories.

use super::worktree_swarm::{
    promote_rsi_winner, prune_rsi_cohort, snapshot_rsi_result, CreatedRsiWorktree, PromoteRequest,
};
use super::worktree_swarm_fixture::{create, git, parent, read, write, Parent};

async fn finished_winner(parent: &Parent) -> (CreatedRsiWorktree, String) {
    let child = create(parent, "w1", 0, None).await;
    let c = &child.child_worktree_path;
    write(&c.join("src/lib.rs"), "fn main() { fast(); }\n");
    write(&c.join("canvases/hero/index.json"), "{\"v\":2}");
    let result = snapshot_rsi_result(c, "/root/w1").await.unwrap();
    (child, result)
}

#[tokio::test]
async fn promoting_a_winner_applies_its_work_and_pruning_leaves_nothing() {
    let parent = parent().await;
    write(&parent.path.join("canvases/hero/index.json"), "{\"v\":1}");
    write(&parent.path.join("canvases/local/lock.sock"), "keep");
    let (child, result) = finished_winner(&parent).await;
    let other = create(&parent, "w2", 1, None).await;

    let receipt = promote_rsi_winner(&PromoteRequest {
        parent_worktree: &parent.path,
        parent_drafts: None,
        winner_worktree: &child.child_worktree_path,
        winner_drafts: None,
        seed_commit_sha: &child.seed_commit_sha,
        result_commit_sha: &result,
    })
    .await
    .unwrap();

    assert_eq!(receipt.applied_commit_sha, result);
    assert_eq!(receipt.changed_files, 2);
    assert_eq!(
        read(&parent.path.join("src/lib.rs")),
        "fn main() { fast(); }\n"
    );
    assert_eq!(
        read(&parent.path.join("canvases/hero/index.json")),
        "{\"v\":2}"
    );
    assert_eq!(read(&parent.path.join("canvases/local/lock.sock")), "keep");

    let removed = prune_rsi_cohort(&parent.path, &parent.roots, "run_1")
        .await
        .unwrap();
    assert_eq!(removed, 2);
    assert!(!child.child_worktree_path.exists() && !other.child_worktree_path.exists());
    assert!(!parent.roots.worktrees.join(".rsi/run_1").exists());
    assert_eq!(
        git(&parent.path, &["worktree", "list"])
            .await
            .lines()
            .count(),
        1
    );
    assert!(!parent.path.join("canvases/hero.rsi-new").exists());
}

#[tokio::test]
async fn a_conflicting_promotion_changes_nothing_and_keeps_the_winner() {
    let parent = parent().await;
    let (child, result) = finished_winner(&parent).await;
    write(&parent.path.join("src/lib.rs"), "fn main() { other(); }\n");

    let error = promote_rsi_winner(&PromoteRequest {
        parent_worktree: &parent.path,
        parent_drafts: None,
        winner_worktree: &child.child_worktree_path,
        winner_drafts: None,
        seed_commit_sha: &child.seed_commit_sha,
        result_commit_sha: &result,
    })
    .await
    .unwrap_err();

    assert_eq!(error.code, "promotion_conflict");
    assert!(error.message.contains("src/lib.rs"), "{}", error.message);
    assert_eq!(
        read(&parent.path.join("src/lib.rs")),
        "fn main() { other(); }\n"
    );
    assert!(
        !parent.path.join("canvases").exists(),
        "nothing was half applied"
    );
    assert_eq!(
        read(&child.child_worktree_path.join("src/lib.rs")),
        "fn main() { fast(); }\n"
    );
}

#[tokio::test]
async fn a_winner_without_a_recorded_result_is_refused() {
    let parent = parent().await;
    let error = promote_rsi_winner(&PromoteRequest {
        parent_worktree: &parent.path,
        parent_drafts: None,
        winner_worktree: &parent.path,
        winner_drafts: None,
        seed_commit_sha: "--output=x",
        result_commit_sha: "abcdef1",
    })
    .await
    .unwrap_err();
    assert_eq!(error.code, "invalid_winner_path");
}
