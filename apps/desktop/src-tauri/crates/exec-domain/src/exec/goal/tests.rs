#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;

use super::brief::{read_brief, write_brief, GoalBrief};
use super::layout::goal_dir;
use super::migrate::{migrate_legacy_layout, LoopGoalMetadata};
use super::reconstruct::reconstruct;
use super::run_dir::{append_journal, scaffold_run, write_state, RunState};

fn temporary_root(label: &str) -> PathBuf {
    let root = std::env::temp_dir().join(format!("exec-goal-{label}-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&root).unwrap();
    root
}

fn brief() -> GoalBrief {
    GoalBrief {
        title: "Stabilize the test suite".into(),
        objective: "Find and remove the flaky boundary.".into(),
    }
}

fn state() -> RunState {
    RunState {
        phase: "delegating".into(),
        task_workers: BTreeMap::from([("T-01".into(), "worker-a".into())]),
    }
}

#[test]
fn slug_cannot_traverse() {
    let root = temporary_root("traversal");
    let path = goal_dir(&root, "../../etc", true).unwrap();
    let canonical_root = fs::canonicalize(&root).unwrap();
    assert_eq!(path, canonical_root.join(".exec/goals/------etc"));
    assert!(path.starts_with(&canonical_root));
    assert!(!root.join("etc").exists());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn brief_rewrite_is_byte_identical() {
    let root = temporary_root("brief");
    write_brief(&root, "stabilize-tests", &brief()).unwrap();
    let path = root.join(".exec/goals/stabilize-tests/brief.md");
    let first = fs::read(&path).unwrap();
    write_brief(&root, "stabilize-tests", &brief()).unwrap();
    assert_eq!(fs::read(&path).unwrap(), first);
    assert_eq!(read_brief(&root, "stabilize-tests").unwrap(), brief());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn run_scaffold_keeps_tasks_immutable_and_checkbox_free() {
    let root = temporary_root("scaffold");
    let tasks = vec!["Inspect the failure".into(), "Add a regression test".into()];
    let directory =
        scaffold_run(&root, "stabilize-tests", "r_01", &brief(), &tasks, &state()).unwrap();
    let task_file = fs::read_to_string(directory.join("tasks.md")).unwrap();
    assert!(!task_file.contains("[ ]"));
    assert!(!task_file.contains("[x]"));
    let changed = vec!["Different work".into()];
    assert!(scaffold_run(
        &root,
        "stabilize-tests",
        "r_01",
        &brief(),
        &changed,
        &state()
    )
    .is_err());
    assert_eq!(
        fs::read_to_string(directory.join("tasks.md")).unwrap(),
        task_file
    );
    let _ = fs::remove_dir_all(root);
}

#[test]
fn journal_is_append_only() {
    let root = temporary_root("journal");
    scaffold_run(
        &root,
        "stabilize-tests",
        "r_01",
        &brief(),
        &["Inspect".into()],
        &state(),
    )
    .unwrap();
    let entry = append_journal(
        &root,
        "stabilize-tests",
        "r_01",
        1,
        "plan",
        "Choose the scope.",
    )
    .unwrap();
    assert!(append_journal(
        &root,
        "stabilize-tests",
        "r_01",
        1,
        "plan",
        "Rewrite history."
    )
    .is_err());
    assert_eq!(fs::read_to_string(entry).unwrap(), "Choose the scope.");
    let _ = fs::remove_dir_all(root);
}

#[test]
fn reconstruct_from_disk_round_trip() {
    let root = temporary_root("reconstruct");
    write_brief(&root, "stabilize-tests", &brief()).unwrap();
    scaffold_run(
        &root,
        "stabilize-tests",
        "r_01",
        &brief(),
        &["Inspect".into()],
        &state(),
    )
    .unwrap();
    let next = RunState {
        phase: "running".into(),
        ..state()
    };
    write_state(&root, "stabilize-tests", "r_01", &next).unwrap();
    let reconstructed = reconstruct(&root).unwrap();
    assert_eq!(reconstructed.len(), 1);
    assert_eq!(reconstructed[0].slug, "stabilize-tests");
    assert_eq!(reconstructed[0].brief, brief());
    assert_eq!(reconstructed[0].runs[0].state, next);
    let _ = fs::remove_dir_all(root);
}

#[test]
fn legacy_layout_migrates_once_without_a_split_tree() {
    let root = temporary_root("migration");
    let plan = root.join(".exec/plans/release");
    fs::create_dir_all(&plan).unwrap();
    fs::write(
        plan.join("plan.md"),
        "# Release\n\nShip the verified build.\n\n## Notes\n",
    )
    .unwrap();
    let loop_run = root.join(".exec/loops/nightly/runs/r_01");
    fs::create_dir_all(&loop_run).unwrap();
    fs::write(
        loop_run.join("state.json"),
        "{\"phase\":\"queued\",\"taskWorkers\":{}}",
    )
    .unwrap();
    let metadata = [LoopGoalMetadata {
        loop_id: "nightly".into(),
        brief: brief(),
    }];
    assert!(migrate_legacy_layout(&root, &metadata).unwrap().changed);
    assert!(!root.join(".exec/plans").exists());
    assert!(!root.join(".exec/.goals-migrate").exists());
    assert!(root.join(".exec/goals/release/brief.md").exists());
    assert!(root
        .join(".exec/goals/nightly/runs/r_01/state.json")
        .exists());
    assert!(!migrate_legacy_layout(&root, &metadata).unwrap().changed);
    let _ = fs::remove_dir_all(root);
}
